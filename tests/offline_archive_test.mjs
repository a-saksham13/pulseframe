import assert from 'node:assert/strict';
import { ArchiveFrameAssembler, crc32, decodeArchivePayload } from '../docs/js/offline-archive.js';

assert.equal(crc32(new TextEncoder().encode('123456789')), 0xCBF43926);

function u16(view, offset, value) { view.setUint16(offset, value, true); }
function u32(view, offset, value) { view.setUint32(offset, value, true); }
function makeBegin(part, data) {
  const frame = new Uint8Array(20);
  frame[0] = 0xA7; frame[1] = 0x01; frame[2] = part; frame[3] = 3;
  frame.set(data, 4);
  return frame;
}
function makeData(index, payload) {
  const frame = new Uint8Array(20);
  frame[0] = 0xA7; frame[1] = 0x02;
  new DataView(frame.buffer).setUint16(2, index, true);
  frame.set(payload.subarray(index * 16, Math.min(payload.length, index * 16 + 16)), 4);
  return frame;
}

const payload = new Uint8Array(12);
const values = [100000, 120000];
for (let i = 0; i < 2; i++) {
  const offset = i * 6;
  const red = values[i], ir = values[i] + 10000;
  payload[offset] = red & 255; payload[offset + 1] = (red >> 8) & 255; payload[offset + 2] = (red >> 16) & 3;
  payload[offset + 3] = ir & 255; payload[offset + 4] = (ir >> 8) & 255; payload[offset + 5] = (ir >> 16) & 3;
}
const crc = crc32(payload);
const a = new Uint8Array(16), av = new DataView(a.buffer);
u32(av, 0, 77); u32(av, 4, 9); av.setBigUint64(8, 1760000000000n, true);
const b = new Uint8Array(16), bv = new DataView(b.buffer);
b[0] = 1; u16(bv, 1, 2); u16(bv, 3, 0); u32(bv, 5, 10000); u32(bv, 9, 500); u16(bv, 13, 2);
const c = new Uint8Array(16), cv = new DataView(c.buffer);
u32(cv, 0, 0); u16(cv, 4, payload.length); u32(cv, 6, crc); c[11] = 100;
const assembler = new ArchiveFrameAssembler();
assert.equal(assembler.push(makeBegin(0, a)), null);
assert.equal(assembler.push(makeBegin(1, b)), null);
assert.equal(assembler.push(makeBegin(2, c)), null);
assert.equal(assembler.push(makeData(0, payload)), null);
const end = new Uint8Array(8); end[0] = 0xA7; end[1] = 0x03;
u16(new DataView(end.buffer), 2, payload.length); u32(new DataView(end.buffer), 4, crc);
const result = assembler.push(end);
assert.equal(result.type, 'record');
assert.equal(result.record.recordId, 77);
assert.equal(result.record.deviceSessionId, 9);
assert.equal(result.record.originalPpgCount, 2);
assert.equal(result.record.flags, 0, 'raw record flags byte is decoded');
assert.deepEqual(result.record.ppgSamples.map(sample => sample.sampleIndex), [500, 501]);
assert.deepEqual(result.record.ppgSamples.map(sample => sample.red), values);

const summaryPayload = new Uint8Array(56);
const sv = new DataView(summaryPayload.buffer);
u32(sv, 4, 1500); u32(sv, 8, 375); u32(sv, 52, 5998);
const summaryAssembler = new ArchiveFrameAssembler();
const sh = new Uint8Array(16), shv = new DataView(sh.buffer);
u32(shv, 0, 81); u32(shv, 4, 9); shv.setBigUint64(8, 1760000000000n, true);
const sb = new Uint8Array(16), sbv = new DataView(sb.buffer);
sb[0] = 3; u16(sbv, 1, 1500); u16(sbv, 3, 375); u32(sbv, 5, 0); u32(sbv, 9, 0); u16(sbv, 13, 5998);
const sc = new Uint8Array(16), scv = new DataView(sc.buffer);
u16(scv, 4, 56); u32(scv, 6, crc32(summaryPayload));
summaryAssembler.push(makeBegin(0, sh)); summaryAssembler.push(makeBegin(1, sb)); summaryAssembler.push(makeBegin(2, sc));
for (let i = 0; i < Math.ceil(56 / 16); i++) summaryAssembler.push(makeData(i, summaryPayload));
const summaryEnd = new Uint8Array(8); summaryEnd[0] = 0xA7; summaryEnd[1] = 0x03;
u16(new DataView(summaryEnd.buffer), 2, 56); u32(new DataView(summaryEnd.buffer), 4, crc32(summaryPayload));
const summaryResult = summaryAssembler.push(summaryEnd);
assert.equal(summaryResult.record.summary.originalPpgCount, 5998, 'exact partial sample count survives summary aggregation');

// Medium tier keeps approximately 5 Hz IMU waveforms but carries the exact
// original 25 Hz sample count in the BEGIN flags byte.
const mediumPayload = new Uint8Array(4 + 16);
const mediumHeader = { tier: 'medium', ppgCount: 1, imuCount: 1, firstPpgIndex: 0, flags: 247 };
const mediumDecoded = decodeArchivePayload(mediumHeader, mediumPayload);
assert.equal(mediumDecoded.imuSamples.length, 1);
assert.equal(mediumDecoded.originalImuCount, 247, 'medium tier preserves exact original IMU coverage');
const mediumFrameAssembler = new ArchiveFrameAssembler();
const ma = new Uint8Array(16), mav = new DataView(ma.buffer);
u32(mav, 0, 88); u32(mav, 4, 9); mav.setBigUint64(8, 1760000000000n, true);
const mb = new Uint8Array(16), mbv = new DataView(mb.buffer);
mb[0] = 2; u16(mbv, 1, 1); u16(mbv, 3, 1); u32(mbv, 5, 10000); u32(mbv, 9, 500); u16(mbv, 13, 4);
const mc = new Uint8Array(16), mcv = new DataView(mc.buffer);
u16(mcv, 4, mediumPayload.length); u32(mcv, 6, crc32(mediumPayload)); mc[10] = 247; mc[11] = 25;
mediumFrameAssembler.push(makeBegin(0, ma)); mediumFrameAssembler.push(makeBegin(1, mb)); mediumFrameAssembler.push(makeBegin(2, mc));
mediumFrameAssembler.push(makeData(0, mediumPayload)); mediumFrameAssembler.push(makeData(1, mediumPayload));
const mediumEnd = new Uint8Array(8); mediumEnd[0] = 0xA7; mediumEnd[1] = 0x03;
u16(new DataView(mediumEnd.buffer), 2, mediumPayload.length); u32(new DataView(mediumEnd.buffer), 4, crc32(mediumPayload));
const mediumFrameResult = mediumFrameAssembler.push(mediumEnd);
assert.equal(mediumFrameResult.record.flags, 247, 'BEGIN flags byte carries the original 25 Hz IMU count');
assert.equal(mediumFrameResult.record.originalImuCount, 247);
const mediumFallback = decodeArchivePayload({ ...mediumHeader, flags: 0, imuCount: 50 }, new Uint8Array(4 + 50 * 16));
assert.equal(mediumFallback.originalImuCount, 250, 'legacy medium records use a 5x estimate when no exact count is present');

const broken = new ArchiveFrameAssembler();
broken.push(makeBegin(0, a)); broken.push(makeBegin(1, b)); broken.push(makeBegin(2, c));
assert.throws(() => broken.push(end), /missing data frame/);


const ackAssembler = new ArchiveFrameAssembler();
const ackFrame = new Uint8Array([0xA7, 0x06, 77, 0, 0, 0, 1]);
assert.deepEqual(ackAssembler.push(ackFrame), { type: 'ack', recordId: 77, success: true });
const failedAckFrame = new Uint8Array([0xA7, 0x06, 78, 0, 0, 0, 0]);
assert.deepEqual(ackAssembler.push(failedAckFrame), { type: 'ack', recordId: 78, success: false });

const errorAssembler = new ArchiveFrameAssembler();
const errorFrame = new Uint8Array([0xA7, 0x05, 0x01]);
const archiveError = errorAssembler.push(errorFrame);
assert.equal(archiveError.type, 'error');
assert.match(archiveError.message, /could not commit.*flash/i);

console.log('Offline archive BEGIN/DATA/END/ACK assembly, CRC, tier metadata, exact sample counts and error signaling: PASS');
