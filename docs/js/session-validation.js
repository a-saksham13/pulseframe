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

export function summarizeSession(metrics = [], sampleCount = 0, missingSamples = 0, duplicateSamples = 0, signalEvents = [], sampleDiagnostics = {}) {
  const rows = Array.isArray(metrics) ? metrics : [];
  const events = Array.isArray(signalEvents) ? signalEvents : [];
  const hrRows = rows.filter(row => Number.isFinite(row.hr) && row.quality !== 'POOR');
  const hrValues = hrRows.map(row => row.hr);
  const qualityValues = rows.map(row => row.qualityScore).filter(Number.isFinite);
  const fullConsensusRows = rows.filter(row => row.consensusStatus === 'full_consensus');
  const partialConsensusRows = rows.filter(row => row.consensusStatus === 'partial_consensus');
  const respiratoryRows = rows.filter(row => Number.isFinite(row.respiratoryRate));
  const respiratoryValues = respiratoryRows.map(row => row.respiratoryRate);
  const ratioRows = rows.filter(row => row.spo2QualityEligible === true && Number.isFinite(row.ratioOfRatios));
  const ratioValues = ratioRows.map(row => row.ratioOfRatios);
  const ratioMadValues = rows.map(row => row.ratioOfRatiosMad).filter(Number.isFinite);
  const eventAgreementValues = rows.map(row => row.eventAgreement).filter(Number.isFinite);
  const redPulsatility = rows.map(row => row.redAcDcProxyPercent).filter(Number.isFinite);
  const irPulsatility = rows.map(row => row.irAcDcProxyPercent).filter(Number.isFinite);
  const detectorNames = ['prominence', 'elgendi_erma', 'msptd_fast_v2'];
  const detectorSummary = {};
  for (const name of detectorNames) {
    const values = rows.map(row => row.detectorHr?.[name]).filter(Number.isFinite);
    detectorSummary[name] = {
      windows: values.length,
      medianHrBpm: median(values),
      meanHrBpm: mean(values)
    };
  }
  const contactLossEvents = events.filter(event => event.type === 'contact_lost');
  const redWeakEvents = events.filter(event => event.type === 'red_channel_weak');
  const irWeakEvents = events.filter(event => event.type === 'ir_channel_weak');
  const contactLostSeconds = contactLossEvents.reduce((sum, event) => {
    const start = Number(event.startTimeSeconds);
    const end = Number(event.endTimeSeconds);
    return sum + (Number.isFinite(start) && Number.isFinite(end) && end >= start ? end - start : 0);
  }, 0);
  const denominator = Math.max(0, Number(sampleCount) || 0) + Math.max(0, Number(missingSamples) || 0);
  const integrityPercent = denominator > 0
    ? 100 * Math.max(0, Number(sampleCount) || 0) / denominator
    : null;
  const validWindowPercent = rows.length > 0 ? 100 * hrRows.length / rows.length : null;
  const ratioWindowPercent = rows.length > 0 ? 100 * ratioRows.length / rows.length : null;

  const gateStatusCounts = {};
  for (const row of rows) {
    const status = row.spo2Status || 'not_recorded';
    gateStatusCounts[status] = (gateStatusCounts[status] || 0) + 1;
  }

  return {
    totalMetricWindows: rows.length,
    reportableHrWindows: hrRows.length,
    reportableHrWindowPercent: validWindowPercent,
    medianHrBpm: median(hrValues),
    meanHrBpm: mean(hrValues),
    minimumHrBpm: hrValues.length ? Math.min(...hrValues) : null,
    maximumHrBpm: hrValues.length ? Math.max(...hrValues) : null,
    meanExperimentalSqi: mean(qualityValues),
    meanBeatEventAgreement: mean(eventAgreementValues),
    fullConsensusWindows: fullConsensusRows.length,
    fullConsensusWindowPercent: rows.length ? 100 * fullConsensusRows.length / rows.length : null,
    partialConsensusWindows: partialConsensusRows.length,
    detectorSummary,
    respiratoryConsensusWindows: respiratoryRows.length,
    medianRespiratoryCandidateBpm: median(respiratoryValues),
    spo2RatioEligibleWindows: ratioRows.length,
    spo2RatioEligibleWindowPercent: ratioWindowPercent,
    medianResearchRatio: median(ratioValues),
    medianRatioMad: median(ratioMadValues),
    medianRedAcDcProxyPercent: median(redPulsatility),
    medianIrAcDcProxyPercent: median(irPulsatility),
    spo2GateStatusCounts: gateStatusCounts,
    contactLossEvents: contactLossEvents.length,
    contactLostSeconds,
    contactLostSamples: Math.max(0, Number(sampleDiagnostics.contactLostSamples) || 0),
    redWeakEvents: redWeakEvents.length,
    redWeakSamples: Math.max(0, Number(sampleDiagnostics.redWeakSamples) || 0),
    irWeakEvents: irWeakEvents.length,
    irWeakSamples: Math.max(0, Number(sampleDiagnostics.irWeakSamples) || 0),
    hrInvalidSamples: Math.max(0, Number(sampleDiagnostics.hrInvalidSamples) || 0),
    spo2InvalidSamples: Math.max(0, Number(sampleDiagnostics.spo2InvalidSamples) || 0),
    signalEvents: events.length,
    receivedSamples: Math.max(0, Number(sampleCount) || 0),
    missingSamples: Math.max(0, Number(missingSamples) || 0),
    duplicateSamples: Math.max(0, Number(duplicateSamples) || 0),
    invalidSampleRecords: Math.max(0, Number(sampleDiagnostics.invalidSampleRecords) || 0),
    sampleIntegrityPercent: integrityPercent
  };
}
