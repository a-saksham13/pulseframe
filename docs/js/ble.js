import { ArchiveFrameAssembler } from './offline-archive.js';

export const BLE_UUIDS = Object.freeze({
  service: '9f7a0001-8f2b-4d9a-a3c1-6f5e2a1b0001',
  raw: '9f7a0002-8f2b-4d9a-a3c1-6f5e2a1b0001',
  control: '9f7a0003-8f2b-4d9a-a3c1-6f5e2a1b0001',
  imu: '9f7a0004-8f2b-4d9a-a3c1-6f5e2a1b0001',
  imuStatus: '9f7a0005-8f2b-4d9a-a3c1-6f5e2a1b0001',
  ppgSync: '9f7a0006-8f2b-4d9a-a3c1-6f5e2a1b0001',
  archiveControl: '9f7a0007-8f2b-4d9a-a3c1-6f5e2a1b0001',
  archiveData: '9f7a0008-8f2b-4d9a-a3c1-6f5e2a1b0001',
  archiveStatus: '9f7a0009-8f2b-4d9a-a3c1-6f5e2a1b0001'
});

export class PulseFrameBle {
  constructor({ onSamples, onImu, onPpgSync, onArchiveRecord, onArchiveComplete, onDisconnect, onStatus }) {
    this.device = null;
    this.server = null;
    this.rawCharacteristic = null;
    this.controlCharacteristic = null;
    this.imuCharacteristic = null;
    this.imuStatusCharacteristic = null;
    this.ppgSyncCharacteristic = null;
    this.archiveControlCharacteristic = null;
    this.archiveDataCharacteristic = null;
    this.archiveStatusCharacteristic = null;
    this.archiveAssembler = new ArchiveFrameAssembler();
    this.archiveSyncing = false;
    this.archiveSyncResolver = null;
    this.archiveSyncRejecter = null;
    this.archiveSyncTimeout = null;
    this.archiveAckTimeout = null;
    this.pendingArchiveAck = null;
    this.archiveRecordCount = 0;
    this.archiveRetryCount = 0;
    this.ppgSyncAvailable = false;
    this.ppgSyncNotificationCount = 0;
    this.lastPpgSync = null;
    this.imuAvailable = false;
    this.imuNotificationCount = 0;
    this.imuDecodeErrorCount = 0;
    this.lastImuNotificationBytes = 0;
    this.lastImuNotificationAt = null;
    this.onSamples = onSamples;
    this.onImu = onImu;
    this.onPpgSync = onPpgSync;
    this.onArchiveRecord = onArchiveRecord;
    this.onArchiveComplete = onArchiveComplete;
    this.onDisconnect = onDisconnect;
    this.onStatus = onStatus;
    this.handlePpgValueChanged = this.handlePpgValueChanged.bind(this);
    this.handleImuValueChanged = this.handleImuValueChanged.bind(this);
    this.handlePpgSyncValueChanged = this.handlePpgSyncValueChanged.bind(this);
    this.handleArchiveValueChanged = this.handleArchiveValueChanged.bind(this);
    this.handleDisconnected = this.handleDisconnected.bind(this);
  }

  static isSupported() {
    return Boolean(navigator.bluetooth && window.isSecureContext);
  }

  async connect() {
    if (!PulseFrameBle.isSupported()) {
      throw new Error('Web Bluetooth is unavailable. Open the HTTPS site in Chrome on Android and ensure Bluetooth is enabled.');
    }

    this.onStatus?.('Choose PulseFrame from the Bluetooth device picker…');
    this.device = await navigator.bluetooth.requestDevice({
      filters: [{ services: [BLE_UUIDS.service] }],
      optionalServices: [BLE_UUIDS.service]
    });

    this.device.addEventListener('gattserverdisconnected', this.handleDisconnected);
    this.onStatus?.('Connecting to ' + (this.device.name || 'PulseFrame') + '…');

    this.server = await this.device.gatt.connect();
    const service = await this.server.getPrimaryService(BLE_UUIDS.service);
    this.rawCharacteristic = await service.getCharacteristic(BLE_UUIDS.raw);
    this.controlCharacteristic = await service.getCharacteristic(BLE_UUIDS.control);

    this.rawCharacteristic.addEventListener('characteristicvaluechanged', this.handlePpgValueChanged);
    await this.rawCharacteristic.startNotifications();

    // The PPG stream-sync characteristic (introduced in M3.0.2) provides the
    // first-PPG-sample timestamp on the same firmware clock used by IMU v1.
    try {
      this.ppgSyncCharacteristic = await service.getCharacteristic(BLE_UUIDS.ppgSync);
      this.ppgSyncCharacteristic.addEventListener('characteristicvaluechanged', this.handlePpgSyncValueChanged);
      await this.ppgSyncCharacteristic.startNotifications();
      this.ppgSyncAvailable = true;
    } catch (syncError) {
      this.ppgSyncCharacteristic = null;
      this.ppgSyncAvailable = false;
    }

    // IMU is an additive characteristic. Keep PPG-only compatibility with an
    // older M2.5.x firmware, but clearly report when IMU data is unavailable.
    try {
      this.imuCharacteristic = await service.getCharacteristic(BLE_UUIDS.imu);
      // The status is a separate READ characteristic so its text value is not
      // overwritten by the binary IMU notification stream.
      try {
        this.imuStatusCharacteristic = await service.getCharacteristic(BLE_UUIDS.imuStatus);
        const statusView = await this.imuStatusCharacteristic.readValue();
        const imuStatus = decodeImuStatus(statusView);
        this.imuAvailable = imuStatus === 'IMU_READY';
      } catch (statusError) {
        // Backward compatibility with early M3 firmware that exposed only the
        // IMU notification characteristic (hardware presence not distinguishable).
        this.imuAvailable = true;
      }

      if (this.imuAvailable) {
        this.imuCharacteristic.addEventListener('characteristicvaluechanged', this.handleImuValueChanged);
        await this.imuCharacteristic.startNotifications();
        this.onStatus?.('MPU6050 detected; IMU notifications subscribed. Start a recording to receive samples.');
      } else {
        this.onStatus?.('Connected. PPG enabled; MPU6050 was not detected by the firmware.');
      }
    } catch (error) {
      this.imuCharacteristic = null;
      this.imuStatusCharacteristic = null;
      this.imuAvailable = false;
      this.onStatus?.('Connected. PPG enabled; IMU characteristic unavailable (PPG-only firmware?).');
    }

    // Offline archive is an additive v4 firmware feature. Older firmware remains
    // connectable, but cannot recover data captured while the phone was absent.
    try {
      this.archiveControlCharacteristic = await service.getCharacteristic(BLE_UUIDS.archiveControl);
      this.archiveDataCharacteristic = await service.getCharacteristic(BLE_UUIDS.archiveData);
      this.archiveStatusCharacteristic = await service.getCharacteristic(BLE_UUIDS.archiveStatus);
      this.archiveDataCharacteristic.addEventListener('characteristicvaluechanged', this.handleArchiveValueChanged);
      await this.archiveDataCharacteristic.startNotifications();
      this.onStatus?.('Offline archive ready; checking for saved samples…');
    } catch (archiveError) {
      this.archiveControlCharacteristic = null;
      this.archiveDataCharacteristic = null;
      this.archiveStatusCharacteristic = null;
      this.onStatus?.('Connected. This firmware does not expose offline archive recovery.');
    }

    return this.device.name || 'PulseFrame';
  }

  handlePpgValueChanged(event) {
    try {
      const decoded = decodePpgPacket(event.target.value);
      if (decoded) this.onSamples?.({ ...decoded, receivedAtPerfMs: performance.now() });
    } catch (error) {
      this.onStatus?.('PPG packet decode error: ' + error.message);
    }
  }

  handlePpgSyncValueChanged(event) {
    try {
      const decoded = decodePpgSyncPacket(event?.target?.value);
      if (!decoded) return;
      this.ppgSyncNotificationCount++;
      this.lastPpgSync = decoded;
      this.onPpgSync?.({ ...decoded, source: 'notification', receivedAtPerfMs: performance.now() });
    } catch (error) {
      this.onStatus?.('PPG time-sync notification error: ' + error.message);
    }
  }

  handleImuValueChanged(event) {
    const view = event?.target?.value;
    this.imuNotificationCount++;
    this.lastImuNotificationAt = Date.now();
    this.lastImuNotificationBytes = view?.byteLength ?? 0;
    try {
      const decoded = decodeImuPacket(view);
      if (!decoded) {
        this.imuDecodeErrorCount++;
        this.onStatus?.(`IMU notification received (${this.lastImuNotificationBytes} bytes) but packet was ignored.`);
        return;
      }
      // The v1 wire protocol carries exactly one sample per notification.
      // onImu receives that decoded sample object.
      this.onImu?.(decoded);
      if (this.imuNotificationCount === 1) {
        this.onStatus?.('First IMU notification received; MPU6050 stream is active.');
      }
    } catch (error) {
      this.imuDecodeErrorCount++;
      this.onStatus?.('IMU notification handling error: ' + error.message);
    }
  }

  handleArchiveValueChanged(event) {
    try {
      this.refreshArchiveSyncTimeout();
      const decoded = this.archiveAssembler.push(event?.target?.value);
      if (!decoded || !this.archiveSyncing) return;
      if (decoded.type === 'ack') {
        this.resolveArchiveAck(decoded);
        return;
      }
      if (decoded.type === 'error') {
        this.failArchiveSync(new Error(decoded.message));
        return;
      }
      if (decoded.type === 'empty') {
        this.archiveSyncing = false;
        if (this.archiveSyncTimeout) clearTimeout(this.archiveSyncTimeout);
        this.archiveSyncTimeout = null;
        this.onArchiveComplete?.({ records: this.archiveRecordCount });
        this.archiveSyncResolver?.({ supported: true, records: this.archiveRecordCount });
        this.archiveSyncResolver = null;
        this.archiveSyncRejecter = null;
        return;
      }
      if (decoded.type === 'record') {
        const record = decoded.record;
        if (typeof this.onArchiveRecord !== 'function') {
          this.failArchiveSync(new Error('Offline archive receiver is not configured; device data has not been acknowledged.'));
          return;
        }
        const nextNumber = this.archiveRecordCount + 1;
        this.onStatus?.(`Received offline block ${nextNumber}; saving it on your phone…`);
        Promise.resolve(this.onArchiveRecord(record))
          .then(() => {
            this.onStatus?.(`Offline block ${nextNumber} saved; confirming it with your glasses…`);
            return this.writeArchiveAck(record.recordId);
          })
          .then(() => {
            this.archiveRecordCount++;
            this.archiveRetryCount = 0;
            this.onStatus?.(`Recovered ${this.archiveRecordCount} offline block(s); continuing synchronisation…`);
            return this.requestNextArchiveRecord();
          })
          .catch(error => this.failArchiveSync(error));
      }
    } catch (error) {
      this.archiveAssembler.reset();
      if (this.archiveSyncing && this.archiveRetryCount < 3) {
        this.archiveRetryCount++;
        this.onStatus?.(`Offline archive packet was incomplete; retry ${this.archiveRetryCount}/3…`);
        this.requestNextArchiveRecord().catch(failure => this.failArchiveSync(failure));
      } else {
        this.failArchiveSync(error);
      }
    }
  }

  refreshArchiveSyncTimeout() {
    if (!this.archiveSyncing) return;
    if (this.archiveSyncTimeout) clearTimeout(this.archiveSyncTimeout);
    this.archiveSyncTimeout = setTimeout(() => {
      this.failArchiveSync(new Error('Offline archive transfer made no progress for 60 seconds. Reconnect and retry; unacknowledged blocks remain on the glasses.'));
    }, 60000);
  }

  resolveArchiveAck(decoded) {
    const pending = this.pendingArchiveAck;
    if (!pending) return;
    if (decoded.recordId !== pending.recordId) {
      this.rejectArchiveAck(new Error('The glasses confirmed a different archive record ID.'));
      return;
    }
    if (this.archiveAckTimeout) clearTimeout(this.archiveAckTimeout);
    this.archiveAckTimeout = null;
    this.pendingArchiveAck = null;
    if (decoded.success) pending.resolve(true);
    else pending.reject(new Error('The glasses could not acknowledge the archived record. It remains available for retry.'));
  }

  rejectArchiveAck(error) {
    const pending = this.pendingArchiveAck;
    if (this.archiveAckTimeout) clearTimeout(this.archiveAckTimeout);
    this.archiveAckTimeout = null;
    this.pendingArchiveAck = null;
    pending?.reject(error);
  }

  failArchiveSync(error) {
    this.archiveSyncing = false;
    this.archiveAssembler.reset();
    if (this.archiveSyncTimeout) clearTimeout(this.archiveSyncTimeout);
    this.archiveSyncTimeout = null;
    this.rejectArchiveAck(error);
    this.archiveSyncRejecter?.(error);
    this.archiveSyncResolver = null;
    this.archiveSyncRejecter = null;
  }

  async readArchiveStatus() {
    if (!this.archiveStatusCharacteristic) return null;
    return decodeArchiveStatus(await this.archiveStatusCharacteristic.readValue());
  }

  async syncOfflineArchive() {
    if (!this.archiveControlCharacteristic || !this.archiveDataCharacteristic) {
      return { supported: false, records: 0 };
    }
    if (this.archiveSyncing) throw new Error('Offline archive synchronisation is already running.');
    this.archiveAssembler.reset();
    this.archiveRecordCount = 0;
    this.archiveRetryCount = 0;
    this.archiveSyncing = true;
    const promise = new Promise((resolve, reject) => {
      this.archiveSyncResolver = resolve;
      this.archiveSyncRejecter = reject;
      this.refreshArchiveSyncTimeout();
    });
    try { await this.requestNextArchiveRecord(); }
    catch (error) { this.failArchiveSync(error); }
    return promise;
  }

  async requestNextArchiveRecord() {
    if (!this.archiveControlCharacteristic) throw new Error('Offline archive is unavailable.');
    this.refreshArchiveSyncTimeout();
    await this.writeArchiveCommand(new Uint8Array([0x01]));
  }

  async writeArchiveAck(recordId) {
    if (this.pendingArchiveAck) throw new Error('An archive acknowledgement is already pending.');
    const numericId = Number(recordId);
    const confirmation = new Promise((resolve, reject) => {
      this.pendingArchiveAck = { recordId: numericId, resolve, reject };
      this.archiveAckTimeout = setTimeout(() => {
        this.rejectArchiveAck(new Error('The glasses did not confirm the archive acknowledgement. The record remains safe to retry.'));
      }, 10000);
    });
    const payload = new Uint8Array(5);
    payload[0] = 0x02;
    new DataView(payload.buffer).setUint32(1, numericId, true);
    try {
      await this.writeArchiveCommand(payload);
    } catch (error) {
      this.rejectArchiveAck(error);
    }
    return confirmation;
  }

  async writeArchiveCommand(payload) {
    const characteristic = this.archiveControlCharacteristic;
    if (!characteristic) throw new Error('Offline archive control characteristic is unavailable.');
    if (characteristic.writeValueWithResponse) await characteristic.writeValueWithResponse(payload);
    else await characteristic.writeValue(payload);
  }

  getDiagnostics() {
    return {
      imuAvailable: this.imuAvailable,
      ppgSyncAvailable: this.ppgSyncAvailable,
      ppgSyncNotifications: this.ppgSyncNotificationCount,
      ppgSyncReceived: Boolean(this.lastPpgSync),
      ppgSyncElapsedMs: this.lastPpgSync?.firstSampleElapsedMs ?? null,
      imuNotifications: this.imuNotificationCount,
      imuDecodeErrors: this.imuDecodeErrorCount,
      lastImuNotificationBytes: this.lastImuNotificationBytes,
      lastImuNotificationAt: this.lastImuNotificationAt
    };
  }

  handleDisconnected() {
    this.rawCharacteristic = null;
    this.controlCharacteristic = null;
    this.imuCharacteristic = null;
    this.imuStatusCharacteristic = null;
    this.ppgSyncCharacteristic = null;
    this.archiveControlCharacteristic = null;
    this.archiveDataCharacteristic = null;
    this.archiveStatusCharacteristic = null;
    if (this.archiveSyncing) this.failArchiveSync(new Error('Bluetooth disconnected during archive transfer. Unacknowledged data remains on the glasses.'));
    this.archiveSyncing = false;
    this.ppgSyncAvailable = false;
    this.lastPpgSync = null;
    this.imuAvailable = false;
    this.server = null;
    this.onDisconnect?.();
    this.onStatus?.('Device disconnected.');
  }

  async startStream(sessionStartedAt = Date.now()) {
    if (!this.controlCharacteristic) throw new Error('Connect to PulseFrame first.');
    this.lastPpgSync = null;
    const startPayload = new Uint8Array(9);
    startPayload[0] = 0x01;
    new DataView(startPayload.buffer).setBigUint64(1, BigInt(Math.max(0, Math.floor(sessionStartedAt))), true);
    await this.writeControlBytes(startPayload);

    // Notifications are preferred. The firmware also stores the sync packet
    // in the readable characteristic so a missed notification can be recovered.
    if (this.ppgSyncCharacteristic) {
      const deadline = performance.now() + 1500;
      while (!this.lastPpgSync && performance.now() < deadline) {
        try {
          const view = await this.ppgSyncCharacteristic.readValue();
          const decoded = decodePpgSyncPacket(view);
          if (decoded) {
            this.lastPpgSync = decoded;
            this.onPpgSync?.({ ...decoded, source: 'readback', receivedAtPerfMs: performance.now() });
            break;
          }
        } catch (error) {
          // A transient read failure should not stop otherwise-valid PPG/IMU streaming.
        }
        await new Promise(resolve => setTimeout(resolve, 80));
      }
    }
    return !this.ppgSyncAvailable || Boolean(this.lastPpgSync);
  }

  async stopStream({ timeoutMs = 6000, pollIntervalMs = 100 } = {}) {
    if (!this.controlCharacteristic) throw new Error('Connect to PulseFrame before stopping a recording.');
    if (!this.archiveStatusCharacteristic) {
      throw new Error('This firmware cannot confirm its recording state. Update the glasses firmware before stopping so the app can verify that capture has ended.');
    }

    const before = await this.readArchiveStatus();
    if (!before) throw new Error('The glasses did not return a valid recording-status packet before Stop.');
    const expectedSessionId = Number(before.deviceSessionId) || 0;

    // A GATT write response confirms receipt of the command, not completion of
    // the sensor/FIFO/file-system shutdown. Poll the read-only device status and
    // close the browser session only after both capture flags have cleared.
    let commandWriteError = null;
    try {
      await this.writeControl(0x02);
    } catch (error) {
      // A write response can fail after the peripheral has already received
      // the command. Continue reading status; only device state determines
      // whether Stop completed.
      commandWriteError = error;
    }

    const deadline = performance.now() + timeoutMs;
    let latest = before;
    let lastReadError = null;
    let postCommandStatusRead = false;
    while (performance.now() < deadline) {
      try {
        latest = await this.readArchiveStatus();
        postCommandStatusRead = true;
        lastReadError = null;
        if (!latest) throw new Error('The glasses returned an invalid recording-status packet.');
        if (expectedSessionId > 0 && Number(latest.deviceSessionId) !== expectedSessionId) {
          throw new Error('The device session changed while Stop was being confirmed. Do not disconnect; check the active recording.');
        }
        if (!latest.recordingActive && !latest.archiveCaptureActive) return latest;
      } catch (error) {
        // A transient GATT read error should not immediately turn a successful
        // Stop into a false failure. Retain the most recent read error and retry.
        lastReadError = error;
        if (/device session changed/.test(error.message)) throw error;
      }
      await new Promise(resolve => setTimeout(resolve, pollIntervalMs));
    }

    if (!postCommandStatusRead && lastReadError) {
      throw new Error(`Stop was sent, but the glasses' stopped state could not be verified because status reads failed: ${lastReadError.message}`);
    }
    const stateText = latest?.recordingActive
      ? 'the glasses still report recording active'
      : 'the glasses still report offline capture active';
    const writeDetail = commandWriteError ? ` The Stop write also reported: ${commandWriteError.message}.` : '';
    throw new Error(`Stop was not confirmed within ${timeoutMs / 1000} seconds: ${stateText}.${writeDetail} Keep the glasses connected and retry Stop; the phone session has not been finalized.`);
  }

  async writeControl(command) {
    return this.writeControlBytes(new Uint8Array([command]));
  }

  async writeControlBytes(payload) {
    if (!this.controlCharacteristic) throw new Error('Connect to PulseFrame first.');
    if (this.controlCharacteristic.writeValueWithResponse) await this.controlCharacteristic.writeValueWithResponse(payload);
    else await this.controlCharacteristic.writeValue(payload);
  }

  async disconnect() {
    if (this.device?.gatt?.connected) this.device.gatt.disconnect();
  }
}

/** Firmware offline-archive status v1 (32 bytes). */
export function decodeArchiveStatus(view) {
  if (!(view instanceof DataView) || view.byteLength < 28) return null;
  if (view.getUint8(0) !== 0x53 || view.getUint8(1) !== 0x01) return null;
  const flags = view.getUint8(2);
  return {
    recordingActive: Boolean(flags & 0x01),
    archiveCaptureActive: Boolean(flags & 0x02),
    previousSessionInterrupted: Boolean(flags & 0x04),
    imuAvailable: Boolean(flags & 0x08),
    archiveWriteFailed: Boolean(flags & 0x10),
    deviceSessionId: view.getUint32(4, true),
    sessionStartedAt: Number(view.getBigUint64(8, true)),
    ppgStreamOffsetMs: view.getUint32(16, true),
    ppgSampleIndex: view.getUint32(20, true),
    imuSampleCount: view.getUint32(24, true),
    overflowCount: view.byteLength >= 32 ? view.getUint32(28, true) : 0
  };
}

/**
 * PPG stream-sync protocol v1 (8 bytes): 'T', version=1, 2 reserved bytes,
 * first PPG sample's elapsed milliseconds since firmware stream start (u32 LE).
 */
export function decodePpgSyncPacket(view) {
  if (!(view instanceof DataView) || view.byteLength !== 8) return null;
  if (view.getUint8(0) !== 0x54) return null;
  if (view.getUint8(1) !== 0x01) throw new Error('Unsupported PPG sync protocol version');
  return { firstSampleElapsedMs: view.getUint32(4, true) };
}

/** Existing PPG protocol v1 decoder — unchanged from M2.5.x. */
export function decodePpgPacket(view) {
  if (!(view instanceof DataView) || view.byteLength < 14) return null;
  if (view.getUint8(0) !== 0x50) return null;
  if (view.getUint8(1) !== 0x01) throw new Error('Unsupported PPG protocol version');

  const count = view.getUint8(2);
  if (count < 1 || count > 2) throw new Error('Invalid PPG sample count');
  const expectedLength = 8 + count * 6;
  if (view.byteLength < expectedLength) throw new Error('Incomplete PPG packet');

  const firstSampleIndex = view.getUint32(4, true);
  const samples = [];
  for (let i = 0; i < count; i++) {
    const offset = 8 + i * 6;
    samples.push({
      sampleIndex: firstSampleIndex + i,
      red: readU18(view, offset),
      ir: readU18(view, offset + 3)
    });
  }
  return { firstSampleIndex, samples };
}

/**
 * IMU protocol v1 decoder (20-byte notification):
 * 'I', version, flags, reserved, elapsed_ms u32, then six int16 values.
 * Acceleration is in mg; gyroscope is in 0.1 degrees/second.
 */
export function decodeImuPacket(view) {
  if (!(view instanceof DataView) || view.byteLength !== 20) return null;
  if (view.getUint8(0) !== 0x49) return null;
  if (view.getUint8(1) !== 0x01) throw new Error('Unsupported IMU protocol version');
  const flags = view.getUint8(2);
  if ((flags & 0x01) === 0) throw new Error('IMU packet marked invalid');

  const elapsedMs = view.getUint32(4, true);
  return {
    elapsedMs,
    timeSeconds: elapsedMs / 1000,
    axMg: view.getInt16(8, true),
    ayMg: view.getInt16(10, true),
    azMg: view.getInt16(12, true),
    gxDpsX10: view.getInt16(14, true),
    gyDpsX10: view.getInt16(16, true),
    gzDpsX10: view.getInt16(18, true)
  };
}

function decodeAscii(view) {
  return new TextDecoder().decode(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
}

export function decodeImuStatus(view) {
  if (!(view instanceof DataView)) return 'UNKNOWN';
  const value = decodeAscii(view).replaceAll('\u0000', '').trim();
  return value === 'IMU_READY' || value === 'NO_IMU' ? value : 'UNKNOWN';
}

function readU18(view, offset) {
  return view.getUint8(offset)
    | (view.getUint8(offset + 1) << 8)
    | ((view.getUint8(offset + 2) & 0x03) << 16);
}
