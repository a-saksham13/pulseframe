export const BLE_UUIDS = Object.freeze({
  service: '9f7a0001-8f2b-4d9a-a3c1-6f5e2a1b0001',
  raw: '9f7a0002-8f2b-4d9a-a3c1-6f5e2a1b0001',
  control: '9f7a0003-8f2b-4d9a-a3c1-6f5e2a1b0001',
  imu: '9f7a0004-8f2b-4d9a-a3c1-6f5e2a1b0001',
  imuStatus: '9f7a0005-8f2b-4d9a-a3c1-6f5e2a1b0001',
  ppgSync: '9f7a0006-8f2b-4d9a-a3c1-6f5e2a1b0001'
});

export class PulseFrameBle {
  constructor({ onSamples, onImu, onPpgSync, onDisconnect, onStatus }) {
    this.device = null;
    this.server = null;
    this.rawCharacteristic = null;
    this.controlCharacteristic = null;
    this.imuCharacteristic = null;
    this.imuStatusCharacteristic = null;
    this.ppgSyncCharacteristic = null;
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
    this.onDisconnect = onDisconnect;
    this.onStatus = onStatus;
    this.handlePpgValueChanged = this.handlePpgValueChanged.bind(this);
    this.handleImuValueChanged = this.handleImuValueChanged.bind(this);
    this.handlePpgSyncValueChanged = this.handlePpgSyncValueChanged.bind(this);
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

    // M3.0.2 adds an explicit first-PPG-sample timestamp on the same firmware
    // clock used by IMU protocol v1. Older firmware remains PPG-compatible.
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
    this.ppgSyncAvailable = false;
    this.lastPpgSync = null;
    this.imuAvailable = false;
    this.server = null;
    this.onDisconnect?.();
    this.onStatus?.('Device disconnected.');
  }

  async startStream() {
    if (!this.controlCharacteristic) throw new Error('Connect to PulseFrame first.');
    this.lastPpgSync = null;
    await this.writeControl(0x01);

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

  async stopStream() {
    if (!this.controlCharacteristic) return;
    await this.writeControl(0x02);
  }

  async writeControl(command) {
    const payload = new Uint8Array([command]);
    if (this.controlCharacteristic.writeValueWithResponse) {
      await this.controlCharacteristic.writeValueWithResponse(payload);
    } else {
      await this.controlCharacteristic.writeValue(payload);
    }
  }

  async disconnect() {
    if (this.device?.gatt?.connected) this.device.gatt.disconnect();
  }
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
