import fs from 'node:fs';
import path from 'node:path';
import { MotionProcessor } from '../docs/js/motion.js';

function parseCsv(filePath) {
  const text = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '').trim();
  const lines = text.split(/\r?\n/);
  const headers = lines[0].split(',');
  const index = Object.fromEntries(headers.map((name, i) => [name, i]));
  return lines.slice(1).filter(Boolean).map(line => {
    const cells = line.split(',');
    const number = name => Number(cells[index[name]]);
    return {
      elapsedMs: number('elapsed_ms'),
      axMg: number('ax_mg'),
      ayMg: number('ay_mg'),
      azMg: number('az_mg'),
      gxDps: number('gx_dps'),
      gyDps: number('gy_dps'),
      gzDps: number('gz_dps')
    };
  });
}

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const pos = (sorted.length - 1) * p;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return lo === hi ? sorted[lo] : sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function median(values) { return percentile(values, 0.5); }

const inputDir = process.argv[2];
const outputPath = process.argv[3] || 'analysis/phase3_replay/m3_0_2_replay.json';
if (!inputDir) {
  console.error('Usage: node analysis/replay_phase3_sessions.mjs <folder-with-*_imu.csv> [output.json]');
  process.exit(2);
}

const conditions = {
  17: 'rest',
  18: 'gentle_head_movement',
  19: 'walking',
  20: 'recovery'
};
const summaries = [];

for (const [id, condition] of Object.entries(conditions)) {
  const filePath = path.join(inputDir, `pulseframe_finger_${id}_imu.csv`);
  const samples = parseCsv(filePath);
  const processor = new MotionProcessor(25);
  const outputs = [];
  let duplicateOrStale = 0;
  for (const sample of samples) {
    const result = processor.push(sample);
    if (result.accepted === false) duplicateOrStale++;
    else outputs.push({ elapsedMs: sample.elapsedMs, ...result });
  }
  const calibratedOutputs = outputs.filter(row =>
    row.baselineStatus !== 'CALIBRATING' && Number.isFinite(row.accelDynamicRmsMg)
  );
  const states = {};
  for (const row of outputs) states[row.state] = (states[row.state] || 0) + 1;
  const accel = calibratedOutputs.map(row => row.accelDynamicRmsMg);
  const gyro = calibratedOutputs.map(row => row.gyroDynamicRmsDps);
  const calibration = processor.snapshot().baseline;
  summaries.push({
    session: Number(id),
    condition,
    filename: path.basename(filePath),
    sampleCount: samples.length,
    durationSeconds: samples.length ? (samples.at(-1).elapsedMs - samples[0].elapsedMs) / 1000 : 0,
    baselineStatus: processor.snapshot().baselineStatus,
    baselineAccepted: calibration?.accepted ?? false,
    baselineSource: calibration?.source ?? 'none',
    calibrationAccelP90Mg: calibration?.accelP90Mg ?? null,
    calibrationGyroP90Dps: calibration?.gyroP90Dps ?? null,
    stationaryAccelLimitMg: processor.snapshot().stationaryAccelLimitMg,
    stationaryGyroLimitDps: processor.snapshot().stationaryGyroLimitDps,
    accelDynamicRmsMedianMg: median(accel),
    accelDynamicRmsP90Mg: percentile(accel, 0.90),
    gyroDynamicRmsMedianDps: median(gyro),
    gyroDynamicRmsP90Dps: percentile(gyro, 0.90),
    stateCounts: states,
    outputs
  });
}

const result = {
  version: 'M3.0.2',
  sampleRateHz: 25,
  calibrationDurationSeconds: 5,
  rollingWindowSeconds: 4,
  globalFallback: {
    source: 'Session 17 stationary reference recording',
    accelDynamicRmsP95Mg: 3.04,
    gyroDynamicRmsP95Dps: 0.132,
    stationaryAccelLimitMg: 5.0,
    stationaryGyroLimitDps: 0.25
  },
  sessions: summaries
};
fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, JSON.stringify(result, null, 2));
console.log(`Replayed ${summaries.length} Phase-3 IMU sessions with the M3.0.2 MotionProcessor.`);
for (const s of summaries) {
  console.log(`${s.session} ${s.condition}: ${s.baselineStatus}; ` +
    `limits=${s.stationaryAccelLimitMg.toFixed(2)} mg/${s.stationaryGyroLimitDps.toFixed(3)} deg/s; ` +
    `states=${JSON.stringify(s.stateCounts)}`);
}
console.log(`Saved ${outputPath}`);
