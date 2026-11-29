import assert from 'node:assert/strict';
import {
  BACKUP_FORMAT, BACKUP_SCHEMA_VERSION, buildBackupPayload,
  normalizeRetentionDays, validateBackupPayload, summarizeMovement, classifyRawStorageStatus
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
