import assert from 'node:assert/strict';
import { decodePpgPacket, decodePpgSyncPacket } from '../docs/js/ble.js';
import { PpgProcessor, analyzePpgWindow, bandpassPpg } from '../docs/js/processor.js';

function putU18(bytes, offset, value) {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >> 8) & 0xff;
  bytes[offset + 2] = (value >> 16) & 0x03;
}

// BLE packet decoder regression.
const bytes = new Uint8Array(20);
bytes[0] = 0x50;
bytes[1] = 0x01;
bytes[2] = 2;
bytes[3] = 0;
new DataView(bytes.buffer).setUint32(4, 1234, true);
putU18(bytes, 8, 100123);
putU18(bytes, 11, 200234);
putU18(bytes, 14, 100456);
putU18(bytes, 17, 200567);
const decoded = decodePpgPacket(new DataView(bytes.buffer));
assert.equal(decoded.firstSampleIndex, 1234);
assert.deepEqual(decoded.samples, [
  { sampleIndex: 1234, red: 100123, ir: 200234 },
  { sampleIndex: 1235, red: 100456, ir: 200567 }
]);

// Shared firmware-clock PPG sync decoder.
const syncBytes = new Uint8Array(8);
syncBytes[0] = 0x54;
syncBytes[1] = 0x01;
new DataView(syncBytes.buffer).setUint32(4, 4013, true);
assert.deepEqual(decodePpgSyncPacket(new DataView(syncBytes.buffer)), {
  firstSampleElapsedMs: 4013
});

// The HR-specific and morphology-specific filter branches must both run.
const probe = Array.from({ length: 1200 }, (_, i) => 100000 + 120 * Math.sin(2 * Math.PI * 1.2 * i / 100));
const hrFiltered = bandpassPpg(probe, 'hr');
const morphologyFiltered = bandpassPpg(probe, 'morphology');
assert.equal(hrFiltered.length, probe.length);
assert.equal(morphologyFiltered.length, probe.length);
assert.ok(hrFiltered.every(Number.isFinite));
assert.ok(morphologyFiltered.every(Number.isFinite));

// Synthetic 72 BPM waveform with a modest second harmonic and baseline drift.
const processor = new PpgProcessor(100);
let lastMetric = null;
for (let i = 0; i < 3000; i++) {
  const t = i / 100;
  const pulse = Math.sin(2 * Math.PI * 1.2 * t)
    + 0.18 * Math.sin(2 * Math.PI * 2.4 * t);
  const drift = 1200 * Math.sin(2 * Math.PI * 0.08 * t);
  const result = processor.push(
    100000 + drift + 120 * pulse,
    110000 + drift + 180 * pulse,
    i
  );
  if (result.metric) lastMetric = result.metric;
}
assert.ok(lastMetric, 'processor should produce an estimate after warm-up');
assert.ok(Math.abs(lastMetric.hr - 72) <= 3, `unexpected candidate HR ${lastMetric.hr}`);
assert.equal(lastMetric.consensusStatus, 'full_consensus');
assert.ok(lastMetric.qualityScore >= 0 && lastMetric.qualityScore <= 1);
assert.ok(Number.isFinite(lastMetric.acDcProxyPercent));
assert.ok(Number.isFinite(lastMetric.ratioOfRatios));
assert.equal(lastMetric.spo2Percent, null, 'uncalibrated R must not be converted into SpO2');

// Synthetic 75 BPM pulse with respiratory modulation at 0.25 Hz (15 breaths/min).
const respiratoryProcessor = new PpgProcessor(100);
let respiratoryMetric = null;
for (let i = 0; i < 6000; i++) {
  const t = i / 100;
  const respiration = Math.sin(2 * Math.PI * 0.25 * t);
  const phase = (t * 1.25) % 1;
  const pulse = Math.exp(-0.5 * ((phase - 0.18) / 0.055) ** 2)
    - 0.18 * Math.exp(-0.5 * ((phase - 0.48) / 0.08) ** 2);
  const amplitude = 1 + 0.25 * respiration;
  const ir = 110000 + 1500 * respiration + 220 * amplitude * pulse
    + 8 * Math.sin(2 * Math.PI * 13 * t);
  const red = 100000 + 900 * respiration + 120 * amplitude * pulse
    + 8 * Math.sin(2 * Math.PI * 13 * t + 0.1);
  const result = respiratoryProcessor.push(red, ir, i);
  if (result.metric) respiratoryMetric = result.metric;
}
assert.ok(respiratoryMetric, 'long recording should produce metrics');
assert.ok(Math.abs(respiratoryMetric.hr - 75) <= 2,
  `unexpected synthetic HR ${respiratoryMetric.hr}`);
assert.ok(Number.isFinite(respiratoryMetric.respiratoryRate),
  `expected a respiratory research candidate; got ${respiratoryMetric.respiratoryStatus}`);
assert.ok(Math.abs(respiratoryMetric.respiratoryRate - 15) <= 2,
  `unexpected synthetic RR ${respiratoryMetric.respiratoryRate}`);
assert.equal(respiratoryMetric.spo2Percent, null);

// Long-running stream must continue respiratory re-analysis after the 60 s
// rolling history reaches capacity. Absolute device sample indices are used
// for this cadence rather than the capped in-memory buffer length.
const longRunProcessor = new PpgProcessor(100);
for (let i = 0; i < 7500; i++) {
  const t = i / 100;
  const respiration = Math.sin(2 * Math.PI * 0.18 * t);
  const phase = (t * 1.25) % 1;
  const pulse = Math.exp(-0.5 * ((phase - 0.18) / 0.055) ** 2)
    - 0.18 * Math.exp(-0.5 * ((phase - 0.48) / 0.08) ** 2);
  longRunProcessor.push(
    100000 + 900 * respiration + 120 * (1 + 0.2 * respiration) * pulse,
    110000 + 1500 * respiration + 220 * (1 + 0.2 * respiration) * pulse,
    i
  );
}
assert.ok(longRunProcessor.lastRespirationAt > 6000,
  'respiratory re-analysis should continue after the retained 60 s window is full');

// Noisy, non-finite or incompatible-rate inputs should fail safely.
assert.throws(() => analyzePpgWindow([1, 2, 3], [1, 2, 3], 100), /At least 8 seconds/);
assert.throws(() => new PpgProcessor(200), /supports 100 Hz live and 25 Hz compact-archive/);
assert.doesNotThrow(() => new PpgProcessor(25), 'compact archive windows use the supported 25 Hz path');
assert.throws(() => analyzePpgWindow(new Array(800).fill(NaN), new Array(800).fill(NaN), 100), /non-finite/);

console.log('BLE packet decoder: PASS');
console.log('HR and morphology filter branches: PASS');
console.log('Synthetic 72 BPM + baseline drift: PASS', {
  hr: lastMetric.hr,
  quality: lastMetric.quality,
  consensus: lastMetric.consensusStatus
});
console.log('Synthetic 15 breaths/min respiratory modulation: PASS', {
  hr: respiratoryMetric.hr,
  rr: respiratoryMetric.respiratoryRate,
  status: respiratoryMetric.respiratoryStatus
});
console.log('Long-stream respiratory refresh beyond 60 s: PASS');

// SpO2 ratio is exposed only when both channels pass the engineering quality gates.
const gateN = 3000;
const gateRed = [], gateIr = [];
for (let i = 0; i < gateN; i++) {
  const t = i / 100;
  const pulse = Math.sin(2 * Math.PI * 1.2 * t) + 0.18 * Math.sin(2 * Math.PI * 2.4 * t);
  gateRed.push(100000 + 60 * pulse + 100 * Math.sin(2 * Math.PI * 0.08 * t));
  gateIr.push(110000 + 100 * pulse + 130 * Math.sin(2 * Math.PI * 0.08 * t));
}
const gatedGood = analyzePpgWindow(gateRed, gateIr, 100);
assert.equal(gatedGood.spo2QualityEligible, true);
assert.ok(Number.isFinite(gatedGood.ratioOfRatios));
assert.equal(gatedGood.spo2Percent, null, 'quality eligibility must not be converted into saturation');
assert.equal(gatedGood.spo2Status, 'ratio_quality_eligible_uncalibrated');

const redWeak = analyzePpgWindow(gateRed.map(v => v - 99000), gateIr, 100);
assert.equal(redWeak.ratioOfRatios, null);
assert.equal(redWeak.spo2QualityEligible, false);
assert.equal(redWeak.spo2Status, 'red_optical_return_too_low');

const contactBlocked = analyzePpgWindow(gateRed, gateIr, 100, { contactStatus: 'RED_CHANNEL_WEAK' });
assert.equal(contactBlocked.ratioOfRatios, null);
assert.equal(contactBlocked.spo2Status, 'red_channel_weak');

console.log('Calibration guard (no SpO2 percentage): PASS');

// A sustained dual-channel collapse near the end of a recording must block
// the RED/IR ratio even when the whole-window medians remain high.
const tailDropRed = gateRed.map((v, i) => i >= 2700 ? 700 : v);
const tailDropIr = gateIr.map((v, i) => i >= 2700 ? 500 : v);
const gatedDropout = analyzePpgWindow(tailDropRed, tailDropIr, 100);
assert.equal(gatedDropout.spo2QualityEligible, false);
assert.equal(gatedDropout.ratioOfRatios, null);
assert.equal(gatedDropout.spo2Status, 'optical_contact_instability');
assert.equal(gatedDropout.spo2GateChecks.redLowReturnFractionOk, false);
assert.ok(gatedDropout.spo2GateDiagnostics.redLowReturnFraction > 0.02);
assert.ok(gatedDropout.spo2GateDiagnostics.irLowReturnFraction > 0.02);
console.log('Sustained dual-channel contact-collapse SpO2 gate: PASS');

// A single weak optical channel must prevent a calibrated SpO2 output.
const redSaturation = analyzePpgWindow(gateRed.map(v => Math.min(262143, v + 180000)), gateIr, 100);
assert.equal(redSaturation.spo2Percent, null);

console.log('Invalid input and sample-rate guards: PASS');
