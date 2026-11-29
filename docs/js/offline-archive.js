/*
 * PulseFrame offline archive transfer protocol v1.
 * Transport is deliberately compatible with the BLE default 20-byte ATT payload.
 */

const FRAME_MAGIC = 0xA7;
const FRAME_BEGIN = 0x01;
const FRAME_DATA = 0x02;
const FRAME_END = 0x03;
const FRAME_EMPTY = 0x04;
const FRAME_ERROR = 0x05;
const FRAME_ACK = 0x06;
const FRAME_DATA_BYTES = 16;

export function crc32(bytes) {
  let crc = 0xFFFFFFFF;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0xEDB88320 : 0);
    }
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function asDataView(value) {
  if (value instanceof DataView) return value;
  if (value instanceof ArrayBuffer) return new DataView(value);
  if (ArrayBuffer.isView(value)) return new DataView(value.buffer, value.byteOffset, value.byteLength);
  throw new TypeError('Archive frame must be an ArrayBuffer or DataView.');
}

export function decodeArchivePayload(header, payload) {
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const ppgSamples = [];
  const imuSamples = [];
  let offset = 0;

  if (header.tier === 'raw') {
    const required = header.ppgCount * 6 + header.imuCount * 16;
    if (payload.length !== required) throw new Error('Raw archive payload length does not match its sample counts.');
    for (let i = 0; i < header.ppgCount; i++) {
      const red = view.getUint8(offset) | (view.getUint8(offset + 1) << 8) | ((view.getUint8(offset + 2) & 0x03) << 16);
      const ir = view.getUint8(offset + 3) | (view.getUint8(offset + 4) << 8) | ((view.getUint8(offset + 5) & 0x03) << 16);
      ppgSamples.push({ sampleIndex: header.firstPpgIndex + i, red, ir });
      offset += 6;
    }
  } else if (header.tier === 'medium') {
    const required = header.ppgCount * 4 + header.imuCount * 16;
    if (payload.length !== required) throw new Error('Compact archive payload length does not match its sample counts.');
    for (let i = 0; i < header.ppgCount; i++) {
      ppgSamples.push({
        sampleIndex: i,
        originalSampleIndex: header.firstPpgIndex + i * 4,
        red: view.getUint16(offset, true) << 2,
        ir: view.getUint16(offset + 2, true) << 2
      });
      offset += 4;
    }
  } else if (['minute', 'hourly', 'daily', 'summary'].includes(header.tier)) {
    if (payload.length !== 56) throw new Error('Archive summary must contain 56 bytes.');
    const summary = {
      elapsedEndMs: view.getUint32(0, true),
      ppgCount: view.getUint32(4, true),
      imuCount: view.getUint32(8, true),
      redMean: view.getUint32(12, true),
      redStd: view.getUint32(16, true),
      redMin: view.getUint32(20, true),
      redMax: view.getUint32(24, true),
      irMean: view.getUint32(28, true),
      irStd: view.getUint32(32, true),
      irMin: view.getUint32(36, true),
      irMax: view.getUint32(40, true),
      accelDynamicRmsMg: view.getUint16(44, true),
      gyroRmsDpsX10: view.getUint16(46, true),
      flags: view.getUint32(48, true),
      originalPpgCount: view.getUint32(52, true) || header.originalPpgCount || view.getUint32(4, true) * 4
    };
    return { ppgSamples, imuSamples, summary: { ...summary, aggregation: header.tier === 'summary' ? 'minute' : header.tier } };
  } else {
    throw new Error(`Unknown archive tier: ${String(header.tier)}`);
  }

  for (let i = 0; i < header.imuCount; i++) {
    imuSamples.push({
      elapsedMs: view.getUint32(offset, true),
      axMg: view.getInt16(offset + 4, true),
      ayMg: view.getInt16(offset + 6, true),
      azMg: view.getInt16(offset + 8, true),
      gxDpsX10: view.getInt16(offset + 10, true),
      gyDpsX10: view.getInt16(offset + 12, true),
      gzDpsX10: view.getInt16(offset + 14, true)
    });
    offset += 16;
  }
  return {
    ppgSamples, imuSamples, summary: null,
    originalPpgCount: Number(header.originalPpgCount) || (header.tier === 'medium' ? header.ppgCount * 4 : header.ppgCount),
    // In raw/medium waveform tiers the BEGIN flags byte carries the exact
    // original 25 Hz IMU count. Older records fall back to the retained rate.
    originalImuCount: header.tier === 'medium'
      ? (Number(header.flags) || (header.imuCount * 5))
      : (Number(header.flags) || header.imuCount)
  };
}

export class ArchiveFrameAssembler {
  constructor() { this.reset(); }

  reset() {
    this.headerParts = new Map();
    this.dataParts = new Map();
    this.header = null;
  }

  push(input) {
    const view = asDataView(input);
    if (view.byteLength < 2 || view.getUint8(0) !== FRAME_MAGIC) return null;
    const kind = view.getUint8(1);
    if (kind === FRAME_EMPTY) {
      this.reset();
      return { type: 'empty' };
    }
    if (kind === FRAME_ERROR) {
      if (view.byteLength !== 3) throw new Error('Archive ERROR frame must be 3 bytes.');
      this.reset();
      const code = view.getUint8(2);
      return {
        type: 'error',
        code,
        message: code === 1
          ? 'The glasses could not commit the latest offline block to flash. The current partial block may be lost if the device loses power.'
          : `The glasses reported an offline archive error (${code}).`
      };
    }
    if (kind === FRAME_ACK) {
      if (view.byteLength !== 7) throw new Error('Archive ACK confirmation must be 7 bytes.');
      return {
        type: 'ack',
        recordId: view.getUint32(2, true),
        success: view.getUint8(6) === 1
      };
    }
    if (kind === FRAME_BEGIN) {
      if (view.byteLength !== 20) throw new Error('Archive BEGIN frame must be 20 bytes.');
      const part = view.getUint8(2);
      const partCount = view.getUint8(3);
      if (partCount !== 3 || part > 2) throw new Error('Unsupported archive header layout.');
      this.headerParts.set(part, new Uint8Array(view.buffer, view.byteOffset + 4, 16).slice());
      if (this.headerParts.size === 3) this._assembleHeader();
      return null;
    }
    if (kind === FRAME_DATA) {
      if (view.byteLength !== 20) throw new Error('Archive DATA frame must be 20 bytes.');
      const chunkIndex = view.getUint16(2, true);
      this.dataParts.set(chunkIndex, new Uint8Array(view.buffer, view.byteOffset + 4, FRAME_DATA_BYTES).slice());
      return null;
    }
    if (kind === FRAME_END) {
      if (view.byteLength !== 8) throw new Error('Archive END frame must be 8 bytes.');
      if (!this.header) throw new Error('Archive END arrived before all header parts.');
      const payloadLength = view.getUint16(2, true);
      const expectedCrc = view.getUint32(4, true);
      if (payloadLength !== this.header.payloadLength || expectedCrc !== this.header.payloadCrc32) {
        throw new Error('Archive END metadata does not match its header.');
      }
      const payload = new Uint8Array(payloadLength);
      let offset = 0;
      const chunks = Math.ceil(payloadLength / FRAME_DATA_BYTES);
      for (let i = 0; i < chunks; i++) {
        const part = this.dataParts.get(i);
        if (!part) throw new Error(`Archive transfer is missing data frame ${i}.`);
        const take = Math.min(FRAME_DATA_BYTES, payloadLength - offset);
        payload.set(part.subarray(0, take), offset);
        offset += take;
      }
      if (crc32(payload) !== expectedCrc) throw new Error('Archive payload checksum failed.');
      const header = this.header;
      const decoded = decodeArchivePayload(header, payload);
      const record = {
        ...header,
        key: `${header.deviceSessionId}:${header.recordId}`,
        payload,
        ...decoded
      };
      this.reset();
      return { type: 'record', record };
    }
    return null;
  }

  _assembleHeader() {
    const a = this.headerParts.get(0);
    const b = this.headerParts.get(1);
    const c = this.headerParts.get(2);
    const av = new DataView(a.buffer, a.byteOffset, a.byteLength);
    const bv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const cv = new DataView(c.buffer, c.byteOffset, c.byteLength);
    const tierCode = bv.getUint8(0);
    const tier = ({ 1: 'raw', 2: 'medium', 3: 'minute', 4: 'hourly', 5: 'daily' })[tierCode];
    if (!tier) throw new Error(`Invalid archive tier code ${tierCode}.`);
    this.header = {
      recordId: av.getUint32(0, true),
      deviceSessionId: av.getUint32(4, true),
      sessionStartedAt: Number(av.getBigUint64(8, true)),
      tier,
      ppgCount: bv.getUint16(1, true),
      imuCount: bv.getUint16(3, true),
      elapsedStartMs: bv.getUint32(5, true),
      firstPpgIndex: bv.getUint32(9, true),
      originalPpgCount: bv.getUint16(13, true),
      ppgStreamOffsetMs: cv.getUint32(0, true),
      payloadLength: cv.getUint16(4, true),
      payloadCrc32: cv.getUint32(6, true),
      flags: cv.getUint8(10),
      sampleRateHz: cv.getUint8(11)
    };
    if (this.header.payloadLength > 10000) throw new Error('Archive payload exceeds the protocol maximum.');
  }
}

export function makeArchiveFrameForTest(kind, bytes) {
  const out = new Uint8Array(20);
  out[0] = FRAME_MAGIC;
  out[1] = kind;
  if (bytes) out.set(bytes.subarray(0, 18), 2);
  return out;
}
