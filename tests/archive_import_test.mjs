import assert from 'node:assert/strict';
import { buildArchiveImport } from '../docs/js/archive-import.js';

const baseSession = {
  id: 12, startedAt: 1760000000000, deviceSessionId: 9,
  sampleCount: 0, metrics: [], archiveCoverage: [], archiveSummaryCoverage: [],
  archiveTierCounts: {}, archiveSummaryCounts: {}, rawChunksSaved: 0
};
const raw = buildArchiveImport({
  recordId: 1, deviceSessionId: 9, tier: 'raw', key: '9:1',
  firstPpgIndex: 1000, ppgCount: 1000, originalPpgCount: 1000,
  elapsedStartMs: 10000, sampleRateHz: 100, ppgSamples: [], imuSamples: []
}, baseSession, 0);
assert.equal(raw.session.sampleCount, 1000);
assert.deepEqual(raw.session.archiveCoverage, [{ startSampleIndex: 1000, endSampleIndex: 2000, tier: 'raw', elapsedStartMs: 10000 }]);

const mediumDuplicate = buildArchiveImport({
  recordId: 2, deviceSessionId: 9, tier: 'medium', key: '9:2',
  firstPpgIndex: 1000, ppgCount: 250, originalPpgCount: 1000,
  elapsedStartMs: 10000, sampleRateHz: 25, ppgSamples: [], imuSamples: []
}, raw.session, 1);
assert.equal(mediumDuplicate.session.sampleCount, 1000, 'raw and medium copies must not double-count the represented samples');
assert.equal(mediumDuplicate.chunk.resolution, 'duplicate_representation');

const mediumNew = buildArchiveImport({
  recordId: 5, deviceSessionId: 9, tier: 'medium', key: '9:5',
  firstPpgIndex: 3000, ppgCount: 25, originalPpgCount: 100,
  elapsedStartMs: 30000, sampleRateHz: 25,
  ppgSamples: [], imuSamples: Array.from({ length: 50 }, (_, i) => ({ elapsedMs: i * 200 })),
  originalImuCount: 247
}, raw.session, 4);
assert.equal(mediumNew.session.archiveImuSampleCount, 247, 'medium tier imports exact represented 25 Hz IMU samples');
assert.equal(mediumNew.session.archiveImuWaveformSampleCount, 50, 'medium waveform count remains distinct from original coverage');

const summary = buildArchiveImport({
  recordId: 3, deviceSessionId: 9, tier: 'hourly', key: '9:3',
  firstPpgIndex: 500, ppgCount: 250, originalPpgCount: 1000,
  elapsedStartMs: 5000, sampleRateHz: 0,
  ppgSamples: [], imuSamples: [],
  summary: { aggregation: 'hourly', ppgCount: 250, originalPpgCount: 1000, imuCount: 0 }
}, raw.session, 2);
assert.equal(summary.session.sampleCount, 1500, 'only the uncovered 500-sample span should be added');
assert.deepEqual(summary.session.archiveSummaryCoverage, [{ startSampleIndex: 500, endSampleIndex: 1000, tier: 'hourly', elapsedStartMs: 5000 }]);
assert.equal(summary.chunk.archiveSummaryEligibleForDailyRollup, false, 'partially overlapping summary stats are not double-counted during later roll-up');
assert.equal(summary.session.archiveSummaryOverlapCount, 1);
assert.equal(summary.session.metrics.length, 0, 'aggregate summaries must not fabricate pulse or oxygen estimates');

const fullyCovered = buildArchiveImport({
  recordId: 4, deviceSessionId: 9, tier: 'daily', key: '9:4',
  firstPpgIndex: 1000, ppgCount: 250, originalPpgCount: 1000,
  elapsedStartMs: 10000,
  ppgSamples: [], imuSamples: [],
  summary: { aggregation: 'daily', ppgCount: 250, originalPpgCount: 1000, imuCount: 0 }
}, raw.session, 3);
assert.equal(fullyCovered.session.sampleCount, 1000, 'a fully overlapping coarse summary must add no sample coverage');
assert.equal(fullyCovered.chunk.archiveSummaryEligibleForDailyRollup, false);
assert.equal(fullyCovered.chunk.duplicateRepresentation, true);


const uniqueSummary = buildArchiveImport({
  recordId: 6, deviceSessionId: 9, tier: 'daily', key: '9:6',
  firstPpgIndex: 5000, ppgCount: 250, originalPpgCount: 1000,
  elapsedStartMs: 50000,
  ppgSamples: [], imuSamples: [],
  summary: { aggregation: 'daily', ppgCount: 250, originalPpgCount: 1000, imuCount: 250 }
}, raw.session, 5);
assert.equal(uniqueSummary.chunk.archiveSummaryEligibleForDailyRollup, true, 'non-overlapping summary statistics remain eligible for long-term roll-up');

console.log('Offline archive import, overlapping representation and summary-coverage accounting: PASS');
