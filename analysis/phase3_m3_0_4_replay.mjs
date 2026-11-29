import fs from 'node:fs';
import path from 'node:path';
import { MotionProcessor } from '../docs/js/motion.js';

const inputDir = process.argv[2];
const outputCsv = process.argv[3] || 'analysis-output/phase3_m3_0_4_replay.csv';
if (!inputDir) {
  console.error('Usage: node analysis/phase3_m3_0_4_replay.mjs <recording-folder> [output.csv]');
  process.exit(2);
}

function readCsv(file) {
  const lines = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/);
  const headers = lines[0].split(',');
  return lines.slice(1).filter(Boolean).map(line => {
    const values = line.split(',');
    return Object.fromEntries(headers.map((h, i) => [h, values[i]]));
  });
}

const results = [];
const imuFiles = fs.readdirSync(inputDir).filter(n => n.endsWith('_imu.csv')).sort();
if (imuFiles.length === 0) throw new Error(`No *_imu.csv files found in ${inputDir}`);
for (const [index, name] of imuFiles.entries()) {
  const trial = String.fromCharCode(65 + index);
  const file = path.join(inputDir, name);
  const rows = readCsv(file);
  const processor = new MotionProcessor(25);
  let previousElapsed = null;
  const states = {};
  let acceptedSamples = 0;
  let gapCount = 0;
  let firstBaselineStatus = 'CALIBRATING';
  let lastBaseline = null;
  let lastLimits = null;

  for (const row of rows) {
    const sample = {
      elapsedMs: Number(row.elapsed_ms),
      axMg: Number(row.ax_mg),
      ayMg: Number(row.ay_mg),
      azMg: Number(row.az_mg),
      gxDps: Number(row.gx_dps),
      gyDps: Number(row.gy_dps),
      gzDps: Number(row.gz_dps)
    };
    if (previousElapsed !== null && sample.elapsedMs - previousElapsed > 60) {
      gapCount++;
      if (processor.snapshot().baselineStatus === 'CALIBRATING') processor.restartCalibration();
      else processor.resetWindow();
    }
    previousElapsed = sample.elapsedMs;
    const metric = processor.push(sample);
    if (metric.accepted !== false) acceptedSamples++;
    if (metric.state && !['CALIBRATING', 'WARMING_UP'].includes(metric.state)) {
      states[metric.state] = (states[metric.state] || 0) + 1;
    }
    firstBaselineStatus = metric.baselineStatus;
    lastBaseline = metric.baseline;
    lastLimits = {
      accel: metric.stationaryAccelLimitMg,
      gyro: metric.stationaryGyroLimitDps
    };
  }
  const classified = Object.values(states).reduce((a, b) => a + b, 0);
  const sessionId = name.match(/_(\d+)_imu\.csv$/)?.[1];
  const metadataCandidates = [
    sessionId ? `pulseframe_session_${sessionId}_metadata.json` : null,
    `trial_${trial}_metadata.json`,
    `${path.basename(name, '_imu.csv')}_metadata.json`
  ].filter(Boolean);
  let condition = 'unknown';
  for (const metaFile of metadataCandidates) {
    try {
      const metadata = JSON.parse(fs.readFileSync(path.join(inputDir, metaFile), 'utf8'));
      condition = metadata.session?.activityConditionLabel || metadata.activityConditionLabel || 'unknown';
      if (condition !== 'unknown') break;
    } catch {}
  }
  const result = {
    trial,
    condition,
    samples: rows.length,
    gapEvents: gapCount,
    baselineStatus: firstBaselineStatus,
    baselineAccelP90: lastBaseline?.accelP90Mg ?? '',
    baselineGyroP90: lastBaseline?.gyroP90Dps ?? '',
    baselineAccelMAD: lastBaseline?.accelMadMg ?? '',
    baselineGyroMAD: lastBaseline?.gyroMadDps ?? '',
    stationaryAccelLimit: lastLimits?.accel ?? '',
    stationaryGyroLimit: lastLimits?.gyro ?? '',
    classifiedWindows: classified,
    ...Object.fromEntries(['STATIONARY','LOW_LEVEL_MOTION','GENERAL_MOTION','WALKING_LIKE'].map(k => [k, states[k] || 0]))
  };
  results.push(result);
  console.log(result);
}

const fields = Object.keys(results[0] || {});
fs.writeFileSync(outputCsv, [fields.join(','), ...results.map(r => fields.map(k => r[k]).join(','))].join('\n') + '\n');
console.log(`Wrote ${outputCsv}`);
