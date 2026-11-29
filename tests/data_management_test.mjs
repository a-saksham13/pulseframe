import assert from 'node:assert/strict';
import {
  BACKUP_FORMAT, BACKUP_SCHEMA_VERSION, buildBackupPayload,
  normalizeRetentionDays, validateBackupPayload, summarizeMovement, classifyRawStorageStatus,
  rollupOldMetrics, addDailySignalSummary
} from '../docs/js/data-management.js';

assert.equal(normalizeRetentionDays('14'), 14);
assert.equal(normalizeRetentionDays('999'), 7);
assert.equal(normalizeRetentionDays('bad'), 7);
assert.equal(classifyRawStorageStatus(4, 0), 'saved');
assert.equal(classifyRawStorageStatus(4, 2), 'partial');
assert.equal(classifyRawStorageStatus(0, 2), 'not_saved');
assert.equal(classifyRawStorageStatus(0, 0), 'no_samples');

const fixture = [{
  session: { id: 3, startedAt: 1000, status: 'completed' },
  chunks: [{ id: 8, sessionId: 3, chunkNo: 0, samples: [{ red: 1, ir: 2 }], imuSamples: [] }]
}];
const backup = buildBackupPayload(fixture, '2026-11-29T00:00:00.000Z');
assert.equal(backup.format, BACKUP_FORMAT);
assert.equal(backup.schemaVersion, BACKUP_SCHEMA_VERSION);
assert.equal(validateBackupPayload(backup).length, 1);
assert.equal(validateBackupPayload({ ...backup, schemaVersion: 2 }).length, 1, 'v4.0 backups remain restorable');
assert.equal(backup.appVersion, '4.2.0');

const legacy = { exportedAt: '2026-01-01T00:00:00.000Z', sessions: fixture };
assert.equal(validateBackupPayload(legacy).length, 1, 'legacy unversioned exports remain restorable');

assert.throws(() => validateBackupPayload({ ...backup, schemaVersion: 99 }), /Unsupported/);
assert.throws(() => validateBackupPayload({ ...backup, sessions: [{ session: { id: 4, startedAt: 1 }, chunks: [{ sessionId: 99, chunkNo: 0, samples: [], imuSamples: [] }] }] }), /wrong session/);
assert.throws(() => validateBackupPayload({ ...backup, sessions: [{ session: { id: 3, startedAt: 1 }, chunks: [{ id: 8, sessionId: 3, chunkNo: 0, samples: [], imuSamples: [] }, { id: 8, sessionId: 3, chunkNo: 1, samples: [], imuSamples: [] }] }] }), /duplicate raw-data/);

const movement = summarizeMovement([
  { motionSummary: { stateCounts: { STATIONARY: 20, WALKING_LIKE: 5 } } },
  { motionSummary: { stateCounts: { STATIONARY: 15, GENERAL_MOTION: 10 } } }
]);
assert.equal(movement[0].state, 'STATIONARY');
assert.equal(movement[0].percent, 70);

console.log('Data-management retention, backup compatibility, validation and movement summaries: PASS');


const rollup = rollupOldMetrics({
  startedAt: Date.parse('2026-01-01T00:00:00Z'),
  metrics: [
    { elapsedSeconds: 10, hr: 60, quality: 'GOOD', motionState: 'STATIONARY', respiratoryRate: 15 },
    { elapsedSeconds: 20, hr: 80, quality: 'POOR', motionState: 'MOVING', respiratoryRate: 18 },
    { elapsedSeconds: 3 * 86400, hr: 70, quality: 'GOOD', respiratoryRate: 16 }
  ]
}, Date.parse('2026-01-03T00:00:00Z'));
assert.equal(rollup.compactedMetricCount, 2);
assert.equal(rollup.metrics.length, 1);
assert.equal(rollup.dailyAggregates[0].meanHr, 70);
assert.equal(rollup.dailyAggregates[0].qualifiedHrCount, 1);
assert.equal(rollup.dailyAggregates[0].meanStillHr, 60);

const dailySignal = { dailySignalAggregates: [] };
addDailySignalSummary(dailySignal, {
  aggregation: 'hourly', ppgCount: 100, imuCount: 25,
  redMean: 1000, redStd: 20, redMin: 950, redMax: 1050,
  irMean: 2000, irStd: 30, irMin: 1900, irMax: 2100,
  accelDynamicRmsMg: 40, gyroRmsDpsX10: 50
}, '2026-01-01');
addDailySignalSummary(dailySignal, {
  aggregation: 'hourly', ppgCount: 100, imuCount: 25,
  redMean: 1100, redStd: 20, redMin: 1050, redMax: 1150,
  irMean: 2100, irStd: 30, irMin: 2000, irMax: 2200,
  accelDynamicRmsMg: 60, gyroRmsDpsX10: 70
}, '2026-01-01');
assert.equal(dailySignal.dailySignalAggregates[0].summaryCount, 2);
assert.equal(dailySignal.dailySignalAggregates[0].meanRed, 1050);
assert.equal(dailySignal.dailySignalAggregates[0].redMin, 950);
assert.equal(Object.hasOwn(dailySignal, 'dailySignalSummaryKeys'), false, 'summary compaction does not retain an unbounded per-record key list');

console.log('Daily metric roll-ups and bounded signal-summary aggregation: PASS');
