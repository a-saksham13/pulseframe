import assert from 'node:assert/strict';
import { decodeImuPacket, decodeImuStatus, decodePpgPacket, decodePpgSyncPacket } from '../docs/js/ble.js';
import {
  MotionProcessor,
  normalizeImuPayload,
  associateNearestMotionSample,
  GLOBAL_MOTION_BASELINE,
  MOTION_CALIBRATION_CONFIG,
  hasFutureMotionBracket
} from '../docs/js/motion.js';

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

function stationarySample(i) {
  const t = i / 25;
  return {
    elapsedMs: (i + 1) * 40,
    axMg: 1.4 * Math.sin(2 * Math.PI * 0.3 * t),
    ayMg: 1.1 * Math.cos(2 * Math.PI * 0.2 * t),
    azMg: 1000 + 1.5 * Math.sin(2 * Math.PI * 0.4 * t),
    gxDps: 0.45 * Math.sin(2 * Math.PI * 3 * t),
    gyDps: 0.30 * Math.cos(2 * Math.PI * 2 * t),
    gzDps: 0.20 * Math.sin(2 * Math.PI * 4 * t)
  };
}

function lowLevelMotionSample(i, offset = 0) {
  const t = (i + offset) / 25;
  return {
    elapsedMs: (i + offset + 1) * 40,
    axMg: 3.0 * Math.sin(2 * Math.PI * 1.1 * t),
    ayMg: 2.5 * Math.cos(2 * Math.PI * 1.1 * t),
    azMg: 1000 + 2.8 * Math.sin(2 * Math.PI * 1.1 * t),
    gxDps: 0.75 * Math.sin(2 * Math.PI * 1.1 * t),
    gyDps: 0.55 * Math.cos(2 * Math.PI * 1.1 * t),
    gzDps: 0.25 * Math.sin(t)
  };
}

function walkingSample(i, offset = 0) {
  const t = (i + offset) / 25;
  const f = 1.8;
  return {
    elapsedMs: (i + offset + 1) * 40,
    axMg: 90 * Math.sin(2 * Math.PI * f * t),
    ayMg: 15 * Math.sin(2 * Math.PI * f * t + 0.4),
    azMg: 1000 + 120 * Math.sin(2 * Math.PI * f * t),
    gxDps: 2 * Math.sin(2 * Math.PI * f * t),
    gyDps: 1.5 * Math.cos(2 * Math.PI * f * t),
    gzDps: Math.sin(2 * Math.PI * f * t)
  };
}

// IMU packet decoding, signed values, elapsed time, and fixed-point units.
const decoded = decodeImuPacket(makeImuPacket());
assert.equal(decoded.elapsedMs, 40);
assert.equal(decoded.axMg, -12);
assert.equal(decoded.ayMg, 34);
assert.equal(decoded.azMg, 1001);
assert.equal(decoded.gxDpsX10, -25);
assert.equal(decoded.gyDpsX10, 120);
assert.equal(decoded.gzDpsX10, 0);
assert.equal(normalizeImuPayload(decoded).length, 1);
assert.equal(normalizeImuPayload({ samples: [decoded, { ...decoded, elapsedMs: 80 }] }).length, 2);
assert.deepEqual(normalizeImuPayload(null), []);

// Hardware presence is distinct from the existence of an IMU characteristic.
const readyStatus = new TextEncoder().encode('IMU_READY');
const absentStatus = new TextEncoder().encode('NO_IMU');
assert.equal(decodeImuStatus(new DataView(readyStatus.buffer)), 'IMU_READY');
assert.equal(decodeImuStatus(new DataView(absentStatus.buffer)), 'NO_IMU');
assert.equal(decodeImuStatus(new DataView(new ArrayBuffer(2))), 'UNKNOWN');
assert.equal(decodeImuPacket(new DataView(new ArrayBuffer(12))), null);
const badMagic = makeImuPacket();
badMagic.setUint8(0, 0x50);
assert.equal(decodeImuPacket(badMagic), null);
const invalidFlags = makeImuPacket();
invalidFlags.setUint8(2, 0);
assert.throws(() => decodeImuPacket(invalidFlags), /marked invalid/);

// Existing PPG protocol v1 remains byte-compatible.
const ppg = new DataView(new ArrayBuffer(14));
ppg.setUint8(0, 0x50); ppg.setUint8(1, 1); ppg.setUint8(2, 1);
ppg.setUint32(4, 9, true);
ppg.setUint8(8, 0x34); ppg.setUint8(9, 0x12); ppg.setUint8(10, 0x02);
ppg.setUint8(11, 0x78); ppg.setUint8(12, 0x56); ppg.setUint8(13, 0x01);
const ppgDecoded = decodePpgPacket(ppg);
assert.equal(ppgDecoded.samples[0].sampleIndex, 9);
assert.equal(ppgDecoded.samples[0].red, 0x21234);
assert.equal(ppgDecoded.samples[0].ir, 0x15678);

// New PPG/IMU common-clock sync notification (8-byte protocol v1).
const syncBuffer = new ArrayBuffer(8);
const syncView = new DataView(syncBuffer);
syncView.setUint8(0, 0x54);
syncView.setUint8(1, 0x01);
syncView.setUint32(4, 4013, true);
assert.deepEqual(decodePpgSyncPacket(syncView), { firstSampleElapsedMs: 4013 });
assert.equal(decodePpgSyncPacket(new DataView(new ArrayBuffer(7))), null);
const badSyncVersion = new DataView(syncBuffer.slice(0));
badSyncVersion.setUint8(1, 2);
assert.throws(() => decodePpgSyncPacket(badSyncVersion), /Unsupported PPG sync/);

// Global fallback is grounded in the user's stationary Phase-3 reference session.
assert.equal(GLOBAL_MOTION_BASELINE.stationaryAccelLimitMg, 20.0);
assert.equal(GLOBAL_MOTION_BASELINE.stationaryGyroLimitDps, 2.0);
assert.equal(MOTION_CALIBRATION_CONFIG.maxAccelP90Mg, 20.0);
assert.equal(MOTION_CALIBRATION_CONFIG.maxGyroP90Dps, 2.2);
assert.equal(MOTION_CALIBRATION_CONFIG.maxAccelMadMg, 3.0);
assert.equal(MOTION_CALIBRATION_CONFIG.maxGyroMadDps, 0.25);
assert.equal(MOTION_CALIBRATION_CONFIG.adaptiveMadMultiplier, 5);
assert.equal(hasFutureMotionBracket(1000, 1021), false);
assert.equal(hasFutureMotionBracket(1000, 1022), true);
assert.equal(hasFutureMotionBracket(1000, null), false);
assert.equal(hasFutureMotionBracket(1000, null, 22, true), true);

// Per-session stationary calibration: 5 seconds at 25 Hz = 125 samples.
const rest = new MotionProcessor(25);
let restMetric;
for (let i = 0; i < 125; i++) restMetric = rest.push(stationarySample(i));
assert.equal(restMetric.baselineStatus, 'CALIBRATED');
assert.equal(restMetric.baseline.source, 'session_stationary_calibration');
assert.ok(restMetric.calibrationProgress >= 1);
for (let i = 125; i < 225; i++) restMetric = rest.push(stationarySample(i));
assert.equal(restMetric.state, 'STATIONARY');
assert.ok(restMetric.motionScore >= 0 && restMetric.motionScore <= 100);
assert.ok(restMetric.stationaryGyroLimitDps > 0.12);

// Gentle movement above the calibrated stationary baseline is now visible.
const head = new MotionProcessor(25);
for (let i = 0; i < 125; i++) head.push(stationarySample(i));
let headMetric;
for (let i = 125; i < 225; i++) headMetric = head.push(lowLevelMotionSample(i));
assert.equal(headMetric.baselineStatus, 'CALIBRATED');
assert.equal(headMetric.state, 'LOW_LEVEL_MOTION');
assert.ok(headMetric.gyroDynamicRmsDps > headMetric.stationaryGyroLimitDps);

// New pilot-rest gate: a stable but higher-noise nose-mounted resting baseline
// (about 12 mg / 1.5 deg/s) must be accepted using p90 + MAD checks.
function pilotRestSample(i) {
  const t = i / 25;
  return {
    elapsedMs: (i + 1) * 40,
    axMg: 11.5 * Math.sin(2 * Math.PI * 0.7 * t),
    ayMg: 11.5 * Math.cos(2 * Math.PI * 0.7 * t),
    azMg: 1000 + 11.5 * Math.sin(2 * Math.PI * 0.7 * t + 0.3),
    gxDps: 1.5 * Math.sin(2 * Math.PI * 0.7 * t),
    gyDps: 1.5 * Math.cos(2 * Math.PI * 0.7 * t),
    gzDps: 1.5 * Math.sin(2 * Math.PI * 0.7 * t + 0.4)
  };
}
const pilotRest = new MotionProcessor(25);
let pilotRestMetric;
for (let i = 0; i < 125; i++) pilotRestMetric = pilotRest.push(pilotRestSample(i));
assert.equal(pilotRestMetric.baselineStatus, 'CALIBRATED');
assert.ok(pilotRestMetric.baseline.accelP90Mg <= 20);
assert.ok(pilotRestMetric.baseline.gyroP90Dps <= 2.2);
assert.ok(pilotRestMetric.baseline.accelMadMg <= 3);
assert.ok(pilotRestMetric.baseline.gyroMadDps <= 0.25);

// Active movement at recording start must still be rejected as a baseline.
const activeBaseline = new MotionProcessor(25);
let activeBaselineMetric;
for (let i = 0; i < 125; i++) activeBaselineMetric = activeBaseline.push(walkingSample(i));
assert.equal(activeBaselineMetric.baselineStatus, 'BASELINE_REJECTED');

// Walking detection is tested after a valid stationary calibration period.
const walking = new MotionProcessor(25);
for (let i = 0; i < 125; i++) walking.push(stationarySample(i));
let walkingMetric;
for (let i = 125; i < 225; i++) walkingMetric = walking.push(walkingSample(i));
assert.equal(walkingMetric.baselineStatus, 'CALIBRATED');
assert.equal(walkingMetric.state, 'WALKING_LIKE');
assert.ok(walkingMetric.walkingPeriodicity > 0.35);
assert.ok(walkingMetric.walkingFrequencyHz >= 0.7 && walkingMetric.walkingFrequencyHz <= 3.0);

// If the first five seconds are not stationary, calibration is rejected and
// the Session-17 global fallback limits are retained.
const rejected = new MotionProcessor(25);
let rejectedMetric;
for (let i = 0; i < 125; i++) rejectedMetric = rejected.push(walkingSample(i));
assert.equal(rejectedMetric.baselineStatus, 'BASELINE_REJECTED');
assert.equal(rejectedMetric.baseline.source, 'global_phase3_fallback');
assert.equal(rejectedMetric.stationaryAccelLimitMg, 20.0);
assert.equal(rejectedMetric.stationaryGyroLimitDps, 2.0);

// Stale timestamps are rejected and resetWindow preserves a valid baseline.
const duplicate = rest.push({
  elapsedMs: 225 * 40,
  axMg: 0, ayMg: 0, azMg: 1000, gxDps: 0, gyDps: 0, gzDps: 0
});
assert.equal(duplicate.accepted, false);
assert.equal(duplicate.reason, 'duplicate_or_stale_timestamp');
rest.resetWindow();
assert.equal(rest.snapshot().sampleCount, 0);
assert.equal(rest.snapshot().baselineStatus, 'CALIBRATED');
assert.equal(rest.snapshot().state, 'WARMING_UP');

// A complete reset starts a new baseline calibration.
rest.reset();
assert.equal(rest.snapshot().baselineStatus, 'CALIBRATING');

// A sample gap during calibration restarts the 5-second calibration window.
const interruptedCalibration = new MotionProcessor(25);
for (let i = 0; i < 60; i++) interruptedCalibration.push(stationarySample(i));
assert.ok(interruptedCalibration.snapshot().calibrationProgress > 0);
interruptedCalibration.restartCalibration();
assert.equal(interruptedCalibration.snapshot().baselineStatus, 'CALIBRATING');
assert.equal(interruptedCalibration.snapshot().calibrationProgress, 0);
for (let i = 0; i < 125; i++) {
  interruptedCalibration.push(stationarySample(i + 100));
}
assert.equal(interruptedCalibration.snapshot().baselineStatus, 'CALIBRATED');

// Nearest-sample temporal association, with signed timing residual.
const motionHistory = [
  { elapsedMs: 4000, motionState: 'STATIONARY' },
  { elapsedMs: 4040, motionState: 'LOW_LEVEL_MOTION' },
  { elapsedMs: 4080, motionState: 'WALKING_LIKE' }
];
const nearest = associateNearestMotionSample(4052, motionHistory, 120);
assert.equal(nearest.elapsedMs, 4040);
assert.equal(nearest.timeDeltaMs, -12);
assert.equal(nearest.absoluteTimeDeltaMs, 12);
assert.equal(associateNearestMotionSample(4500, motionHistory, 120), null);

console.log('M3.0.4 IMU/motion tests passed: calibration, fallback, classification, sync decode and temporal association.');
