import assert from 'node:assert/strict';
import {
  inspectSampleIndex,
  protocolLabel,
  summarizeSession
} from '../docs/js/session-validation.js';

assert.deepEqual(inspectSampleIndex(null, 10), { action: 'accept', missing: 0 });
assert.deepEqual(inspectSampleIndex(10, 10), { action: 'accept', missing: 0 });
assert.deepEqual(inspectSampleIndex(10, 13), { action: 'accept_after_gap', missing: 3 });
assert.deepEqual(inspectSampleIndex(10, 9), { action: 'duplicate_or_stale', missing: 0 });
assert.equal(inspectSampleIndex(10, -1).action, 'invalid');

assert.equal(protocolLabel('controlled_deep_breathing'), 'Controlled deep breathing');
assert.equal(protocolLabel('unrecognized'), 'Other / not specified');

const metrics = [
  { hr: 72, quality: 'GOOD', qualityScore: 0.9, consensusStatus: 'full_consensus', respiratoryRate: null },
  { hr: 74, quality: 'GOOD', qualityScore: 0.8, consensusStatus: 'partial_consensus', respiratoryRate: 14 },
  { hr: null, quality: 'POOR', qualityScore: 0.2, consensusStatus: 'no_consensus', respiratoryRate: null },
  { hr: 76, quality: 'FAIR', qualityScore: 0.6, consensusStatus: 'full_consensus', respiratoryRate: 15 }
];
const summary = summarizeSession(metrics, 980, 20, 2, [], { contactLostSamples: 50, hrInvalidSamples: 75, spo2InvalidSamples: 80, invalidSampleRecords: 2 });
assert.equal(summary.totalMetricWindows, 4);
assert.equal(summary.reportableHrWindows, 3);
assert.equal(summary.reportableHrWindowPercent, 75);
assert.equal(summary.medianHrBpm, 74);
assert.equal(summary.fullConsensusWindows, 2);
assert.equal(summary.respiratoryConsensusWindows, 2);
assert.equal(summary.sampleIntegrityPercent, 98);
assert.equal(summary.duplicateSamples, 2);
assert.equal(summary.contactLostSamples, 50);
assert.equal(summary.hrInvalidSamples, 75);
assert.equal(summary.spo2InvalidSamples, 80);
assert.equal(summary.invalidSampleRecords, 2);

console.log('Session protocol labels: PASS');
console.log('Sample continuity / gap / duplicate inspection: PASS');
console.log('Session HR, quality and integrity summary: PASS');
