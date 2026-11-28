import assert from 'node:assert/strict';
import { decodeImuPacket, decodeImuStatus, decodePpgPacket } from '../docs/js/ble.js';
import { MotionProcessor } from '../docs/js/motion.js';

function makeImuPacket({ elapsedMs = 40, ax = -12, ay = 34, az = 1001, gx = -25, gy = 120, gz = 0 } = {}) {
  const buffer = new ArrayBuffer(20);
  const view = new DataView(buffer);
  view.setUint8(0, 0x49);
  view.setUint8(1, 0x01);
  view.setUint8(2, 0x01);
  view.setUint8(3, 0x00);
  view.setUint32(4, elapsedMs, true);
  view.setInt16(8, ax, true);
  view.setInt16(10, ay, true);
  view.setInt16(12, az, true);
  view.setInt16(14, gx, true);
  view.setInt16(16, gy, true);
  view.setInt16(18, gz, true);
  return view;
}

// IMU packet decoding, signed values, elapsed time, units encoded as fixed point.
const decoded = decodeImuPacket(makeImuPacket());
assert.equal(decoded.elapsedMs, 40);
assert.equal(decoded.axMg, -12);
assert.equal(decoded.ayMg, 34);
assert.equal(decoded.azMg, 1001);
assert.equal(decoded.gxDpsX10, -25);
assert.equal(decoded.gyDpsX10, 120);
assert.equal(decoded.gzDpsX10, 0);

// IMU hardware presence is distinct from characteristic presence.
const readyStatus = new TextEncoder().encode('IMU_READY');
const absentStatus = new TextEncoder().encode('NO_IMU');
assert.equal(decodeImuStatus(new DataView(readyStatus.buffer)), 'IMU_READY');
assert.equal(decodeImuStatus(new DataView(absentStatus.buffer)), 'NO_IMU');
assert.equal(decodeImuStatus(new DataView(new ArrayBuffer(2))), 'UNKNOWN');

// Ignore unrelated or malformed notifications.
assert.equal(decodeImuPacket(new DataView(new ArrayBuffer(12))), null);
const badMagic = makeImuPacket();
badMagic.setUint8(0, 0x50);
assert.equal(decodeImuPacket(badMagic), null);
const invalidFlags = makeImuPacket();
invalidFlags.setUint8(2, 0);
assert.throws(() => decodeImuPacket(invalidFlags), /marked invalid/);

// PPG protocol v1 remains independently decodable and unchanged.
const ppg = new DataView(new ArrayBuffer(14));
ppg.setUint8(0, 0x50); ppg.setUint8(1, 1); ppg.setUint8(2, 1);
ppg.setUint32(4, 9, true);
ppg.setUint8(8, 0x34); ppg.setUint8(9, 0x12); ppg.setUint8(10, 0x02);
ppg.setUint8(11, 0x78); ppg.setUint8(12, 0x56); ppg.setUint8(13, 0x01);
const ppgDecoded = decodePpgPacket(ppg);
assert.equal(ppgDecoded.samples[0].sampleIndex, 9);
assert.equal(ppgDecoded.samples[0].red, 0x21234);
assert.equal(ppgDecoded.samples[0].ir, 0x15678);

// Rest-like synthetic IMU stream.
const rest = new MotionProcessor(25);
let restMetric;
for (let i = 0; i < 125; i++) {
  const t = i / 25;
  restMetric = rest.push({
    elapsedMs: (i + 1) * 40,
    axMg: 4 * Math.sin(2 * Math.PI * 0.3 * t),
    ayMg: 3 * Math.cos(2 * Math.PI * 0.2 * t),
    azMg: 1000 + 4 * Math.sin(2 * Math.PI * 0.4 * t),
    gxDps: 0.4 * Math.sin(t), gyDps: 0.3 * Math.cos(t), gzDps: 0.2
  });
}
assert.equal(restMetric.state, 'REST_LIKE');
assert.ok(restMetric.motionScore >= 0 && restMetric.motionScore <= 100);

// Walking-like synthetic stream: periodic vertical acceleration near 1.8 Hz.
const walking = new MotionProcessor(25);
let walkingMetric;
for (let i = 0; i < 125; i++) {
  const t = i / 25;
  walkingMetric = walking.push({
    elapsedMs: (i + 1) * 40,
    axMg: 90 * Math.sin(2 * Math.PI * 1.8 * t),
    ayMg: 15 * Math.sin(2 * Math.PI * 1.8 * t + 0.4),
    azMg: 1000 + 120 * Math.sin(2 * Math.PI * 1.8 * t),
    gxDps: 2 * Math.sin(2 * Math.PI * 1.8 * t),
    gyDps: 1.5 * Math.cos(2 * Math.PI * 1.8 * t),
    gzDps: 1
  });
}
assert.equal(walkingMetric.state, 'WALKING_LIKE');
assert.ok(walkingMetric.walkingPeriodicity > 0.35);
assert.ok(walkingMetric.walkingFrequencyHz >= 0.7 && walkingMetric.walkingFrequencyHz <= 3.0);

// Head-movement-like stream: strong angular-rate variation, weak linear acceleration.
const head = new MotionProcessor(25);
let headMetric;
for (let i = 0; i < 125; i++) {
  const t = i / 25;
  headMetric = head.push({
    elapsedMs: (i + 1) * 40,
    axMg: 10 * Math.sin(2 * Math.PI * 1.1 * t),
    ayMg: 8 * Math.cos(2 * Math.PI * 1.1 * t),
    azMg: 1000 + 8 * Math.sin(2 * Math.PI * 1.1 * t),
    gxDps: 25 * Math.sin(2 * Math.PI * 1.1 * t),
    gyDps: 18 * Math.cos(2 * Math.PI * 1.1 * t),
    gzDps: 5 * Math.sin(t)
  });
}
assert.equal(headMetric.state, 'HEAD_MOVEMENT_LIKE');

// Duplicate/stale timestamp is rejected.
const duplicate = head.push({
  elapsedMs: 125 * 40,
  axMg: 0, ayMg: 0, azMg: 1000, gxDps: 0, gyDps: 0, gzDps: 0
});
assert.equal(duplicate.accepted, false);
assert.equal(duplicate.reason, 'duplicate_or_stale_timestamp');

// Window remains bounded at 4 seconds (100 samples at 25 Hz).
assert.ok(head.snapshot().sampleCount <= 100);

// A new processor after a stream gap must warm up instead of inheriting old state.
head.reset();
assert.equal(head.snapshot().state, 'WARMING_UP');
assert.equal(head.snapshot().sampleCount, 0);

console.log('M3 IMU and motion tests passed.');
