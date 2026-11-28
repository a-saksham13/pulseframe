export const RECORDING_PROTOCOLS = Object.freeze({
  natural_breathing: 'Natural breathing',
  controlled_deep_breathing: 'Controlled deep breathing',
  paced_breathing: 'Paced breathing',
  other: 'Other / not specified'
});

export function protocolLabel(protocol) {
  return RECORDING_PROTOCOLS[protocol] || 'Other / not specified';
}

export function inspectSampleIndex(expectedIndex, receivedIndex) {
  const received = Number(receivedIndex);
  if (!Number.isInteger(received) || received < 0) {
    return { action: 'invalid', missing: 0 };
  }
  if (expectedIndex === null || expectedIndex === undefined) {
    return { action: 'accept', missing: 0 };
  }
  if (received < expectedIndex) {
    return { action: 'duplicate_or_stale', missing: 0 };
  }
  if (received > expectedIndex) {
    return { action: 'accept_after_gap', missing: received - expectedIndex };
  }
  return { action: 'accept', missing: 0 };
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

function mean(values) {
  if (!values.length) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

export function summarizeSession(metrics = [], sampleCount = 0, missingSamples = 0, duplicateSamples = 0) {
  const rows = Array.isArray(metrics) ? metrics : [];
  const hrRows = rows.filter(row => Number.isFinite(row.hr) && row.quality !== 'POOR');
  const hrValues = hrRows.map(row => row.hr);
  const qualityValues = rows.map(row => row.qualityScore).filter(Number.isFinite);
  const consensusRows = rows.filter(row => row.consensusStatus === 'full_consensus');
  const respiratoryRows = rows.filter(row => Number.isFinite(row.respiratoryRate));
  const respiratoryValues = respiratoryRows.map(row => row.respiratoryRate);
  const denominator = Math.max(0, Number(sampleCount) || 0) + Math.max(0, Number(missingSamples) || 0);
  const integrityPercent = denominator > 0
    ? 100 * Math.max(0, Number(sampleCount) || 0) / denominator
    : null;
  const validWindowPercent = rows.length > 0 ? 100 * hrRows.length / rows.length : null;

  return {
    totalMetricWindows: rows.length,
    reportableHrWindows: hrRows.length,
    reportableHrWindowPercent: validWindowPercent,
    medianHrBpm: median(hrValues),
    meanHrBpm: mean(hrValues),
    minimumHrBpm: hrValues.length ? Math.min(...hrValues) : null,
    maximumHrBpm: hrValues.length ? Math.max(...hrValues) : null,
    meanExperimentalSqi: mean(qualityValues),
    fullConsensusWindows: consensusRows.length,
    fullConsensusWindowPercent: rows.length ? 100 * consensusRows.length / rows.length : null,
    respiratoryConsensusWindows: respiratoryRows.length,
    medianRespiratoryCandidateBpm: median(respiratoryValues),
    receivedSamples: Math.max(0, Number(sampleCount) || 0),
    missingSamples: Math.max(0, Number(missingSamples) || 0),
    duplicateSamples: Math.max(0, Number(duplicateSamples) || 0),
    sampleIntegrityPercent: integrityPercent
  };
}
