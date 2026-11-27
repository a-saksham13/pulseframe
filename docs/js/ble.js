export const BLE_UUIDS = Object.freeze({
  service: '9f7a0001-8f2b-4d9a-a3c1-6f5e2a1b0001',
  raw: '9f7a0002-8f2b-4d9a-a3c1-6f5e2a1b0001',
  control: '9f7a0003-8f2b-4d9a-a3c1-6f5e2a1b0001'
});

export class PulseFrameBle {
  constructor({ onSamples, onDisconnect, onStatus }) {
    this.device = null;
    this.server = null;
    this.rawCharacteristic = null;
    this.controlCharacteristic = null;
    this.onSamples = onSamples;
    this.onDisconnect = onDisconnect;
    this.onStatus = onStatus;
    this.handleValueChanged = this.handleValueChanged.bind(this);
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

    this.rawCharacteristic.addEventListener('characteristicvaluechanged', this.handleValueChanged);
    await this.rawCharacteristic.startNotifications();

    this.onStatus?.('Connected. Notifications enabled.');
    return this.device.name || 'PulseFrame';
  }

  handleValueChanged(event) {
    const view = event.target.value;
    try {
      const decoded = decodePpgPacket(view);
      if (decoded) this.onSamples?.(decoded);
    } catch (error) {
      this.onStatus?.('Packet decode error: ' + error.message);
    }
  }

  handleDisconnected() {
    this.rawCharacteristic = null;
    this.controlCharacteristic = null;
    this.server = null;
    this.onDisconnect?.();
    this.onStatus?.('Device disconnected.');
  }

  async startStream() {
    if (!this.controlCharacteristic) throw new Error('Connect to PulseFrame first.');
    await this.writeControl(0x01);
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
 * Protocol v1 decoder.
 * Header: 'P', version, count, reserved, firstSampleIndex (uint32 LE).
 * Each sample: RED uint18 LE (3 bytes), IR uint18 LE (3 bytes).
 */
export function decodePpgPacket(view) {
  if (!(view instanceof DataView) || view.byteLength < 14) return null;
  if (view.getUint8(0) !== 0x50) return null;
  if (view.getUint8(1) !== 0x01) throw new Error('Unsupported protocol version');

  const count = view.getUint8(2);
  if (count < 1 || count > 2) throw new Error('Invalid sample count');
  const expectedLength = 8 + count * 6;
  if (view.byteLength < expectedLength) throw new Error('Incomplete PPG packet');

  const firstSampleIndex = view.getUint32(4, true);
  const samples = [];

  for (let i = 0; i < count; i++) {
    const offset = 8 + i * 6;
    const red = readU18(view, offset);
    const ir = readU18(view, offset + 3);
    samples.push({ sampleIndex: firstSampleIndex + i, red, ir });
  }

  return { firstSampleIndex, samples };
}

function readU18(view, offset) {
  return view.getUint8(offset)
    | (view.getUint8(offset + 1) << 8)
    | ((view.getUint8(offset + 2) & 0x03) << 16);
}
