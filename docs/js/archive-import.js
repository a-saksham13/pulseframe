import { analyzePpgWindow } from './processor.js';

const TIER_RESOLUTION_RANK = Object.freeze({ raw: 2, medium: 1 });

function addArchiveMetric(session, metric) {
  if (!metric) return;
  const metrics = Array.isArray(session.metrics) ? session.metrics : (session.metrics = []);
  const existingIndex = metrics.findIndex(item => item.archiveBlockStartMs === metric.archiveBlockStartMs);
  if (existingIndex < 0) {
    metrics.push(metric);
  } else {
    const current = metrics[existingIndex];
    const currentRank = TIER_RESOLUTION_RANK[current.archiveTier] || 0;
    const incomingRank = TIER_RESOLUTION_RANK[metric.archiveTier] || 0;
    if (incomingRank > currentRank) metrics[existingIndex] = metric;
  }
  metrics.sort((a, b) => (a.elapsedSeconds || 0) - (b.elapsedSeconds || 0));
}

function makeArchiveMetric(record, fs) {
  const samples = record.ppgSamples || [];
  if (samples.length < fs * 8) return null;
  const red = samples.map(sample => sample.red);
  const ir = samples.map(sample => sample.ir);
  let result;
  try {
    result = analyzePpgWindow(red, ir, fs);
  } catch {
    return null;
  }
  const elapsedStartMs = Number(record.elapsedStartMs) || 0;
  const elapsedSeconds = (elapsedStartMs + (samples.length - 1) * 1000 / fs) / 1000;
  return {
    elapsedSeconds,
    archiveBlockStartMs: elapsedStartMs,
    archiveTier: record.tier,
    sourceResolution: record.tier === 'raw' ? 'offline_raw_100hz' : 'offline_compact_25hz',
    hr: Number.isFinite(result.hr) ? result.hr : null,
    candidateHr: Number.isFinite(result.candidateHr) ? result.candidateHr : null,
    quality: result.quality || 'UNKNOWN',
    qualityScore: Number.isFinite(result.qualityScore) ? result.qualityScore : null,
    consensusStatus: result.consensusStatus || 'archive_window_analysis',
    spo2Percent: null,
    spo2Status: 'not_calibrated',
    spo2QualityEligible: result.spo2QualityEligible === true,
    ratioOfRatios: Number.isFinite(result.ratioOfRatios) ? result.ratioOfRatios : null,
    respiratoryRate: null,
    respiratoryStatus: 'not_estimable_from_single_archive_block',
    motionState: 'UNAVAILABLE',
    motionAssociationStatus: 'NOT_AVAILABLE',
    archived: true
  };
}

/**
 * Convert a checksum-verified device archive record to a phone-side database
 * chunk and update the session snapshot. The caller commits both atomically
 * before acknowledging the device record.
 */
export function buildArchiveImport(record, session, chunkNo) {
  if (!record || !Number.isSafeInteger(Number(record.recordId)) || !Number.isSafeInteger(Number(record.deviceSessionId))) {
    throw new Error('Offline archive record has invalid device identifiers.');
  }
  const nextSession = {
    ...session,
    metrics: [...(session?.metrics || [])],
    archiveCoverage: [...(session?.archiveCoverage || [])],
    archiveTierCounts: { ...(session?.archiveTierCounts || {}) },
    archiveSummaryCounts: { ...(session?.archiveSummaryCounts || {}) },
    archiveSummaryCoverage: [...(session?.archiveSummaryCoverage || [])]
  };
  const isWaveform = record.tier === 'raw' || record.tier === 'medium';
  const fs = record.tier === 'raw' ? 100 : record.tier === 'medium' ? 25 : 0;
  const originalStride = record.tier === 'medium' ? 4 : 1;
  let summaryEligibleForDailyRollup = false;
  let summaryOverlapDetected = false;
  const ppgSamples = isWaveform ? (record.ppgSamples || []) : [];
  const imuSamples = isWaveform ? (record.imuSamples || []) : [];
  const intervalStart = Number(record.firstPpgIndex) || 0;
  const representedOriginalSamples = Number(record.originalPpgCount) || (Number(record.ppgCount) || ppgSamples.length) * originalStride;
  const intervalEnd = intervalStart + representedOriginalSamples;
  const existingCoverageIndex = isWaveform
    ? nextSession.archiveCoverage.findIndex(item => item.startSampleIndex === intervalStart && item.endSampleIndex === intervalEnd)
    : -1;
  const duplicateRepresentation = existingCoverageIndex >= 0 &&
    (TIER_RESOLUTION_RANK[nextSession.archiveCoverage[existingCoverageIndex].tier] || 0) >=
      (TIER_RESOLUTION_RANK[record.tier] || 0);

  if (isWaveform) {
    if (existingCoverageIndex < 0) {
      nextSession.archiveCoverage.push({
        startSampleIndex: intervalStart,
        endSampleIndex: intervalEnd,
        tier: record.tier,
        elapsedStartMs: Number(record.elapsedStartMs) || 0
      });
      nextSession.sampleCount = (Number(nextSession.sampleCount) || 0) + Math.max(0, intervalEnd - intervalStart);
      nextSession.archiveOriginalSampleCount = (Number(nextSession.archiveOriginalSampleCount) || 0) + Math.max(0, intervalEnd - intervalStart);
      nextSession.rawChunksSaved = (Number(nextSession.rawChunksSaved) || 0) + 1;
    } else if (!duplicateRepresentation) {
      nextSession.archiveCoverage[existingCoverageIndex] = {
        startSampleIndex: intervalStart,
        endSampleIndex: intervalEnd,
        tier: record.tier,
        elapsedStartMs: Number(record.elapsedStartMs) || 0
      };
    }
    if (!duplicateRepresentation) addArchiveMetric(nextSession, makeArchiveMetric(record, fs));
    const originalImuCount = Number(record.originalImuCount) ||
      (record.tier === 'medium' ? imuSamples.length * 5 : imuSamples.length);
    nextSession.archiveImuSampleCount = (Number(nextSession.archiveImuSampleCount) || 0) +
      (duplicateRepresentation ? 0 : originalImuCount);
    nextSession.archiveImuWaveformSampleCount = (Number(nextSession.archiveImuWaveformSampleCount) || 0) +
      (duplicateRepresentation ? 0 : imuSamples.length);
    nextSession.archiveMaxSampleIndex = Math.max(Number(nextSession.archiveMaxSampleIndex) || 0, intervalEnd);
    nextSession.lastPpgSampleIndex = Math.max(Number(nextSession.lastPpgSampleIndex) || 0, intervalEnd);
  } else {
    nextSession.archiveSummaryCounts[record.tier] = (nextSession.archiveSummaryCounts[record.tier] || 0) + 1;
    const summaryPpgCount = Math.max(0, Number(record.summary?.ppgCount) || 0);
    // The firmware carries the exact original 100 Hz sample count, so final
    // partial blocks are not rounded up to a fictitious multiple of four.
    const summaryStart = Number(record.firstPpgIndex) || 0;
    const summaryOriginalCount = Math.max(0, Number(record.summary?.originalPpgCount) || Number(record.originalPpgCount) || summaryPpgCount * 4);
    const summaryEnd = summaryStart + summaryOriginalCount;
    const existingSpans = [
      ...nextSession.archiveCoverage,
      ...nextSession.archiveSummaryCoverage
    ];
    const ranges = existingSpans
      .map(item => ({ start: Number(item.startSampleIndex), end: Number(item.endSampleIndex) }))
      .filter(item => Number.isFinite(item.start) && Number.isFinite(item.end) && item.end > item.start)
      .sort((a, b) => a.start - b.start);
    const uncovered = [];
    let cursor = summaryStart;
    for (const range of ranges) {
      if (range.end <= cursor || range.start >= summaryEnd) continue;
      if (range.start > cursor) uncovered.push({ start: cursor, end: Math.min(range.start, summaryEnd) });
      cursor = Math.max(cursor, range.end);
      if (cursor >= summaryEnd) break;
    }
    if (cursor < summaryEnd) uncovered.push({ start: cursor, end: summaryEnd });
    const uncoveredCount = uncovered.reduce((sum, range) => sum + Math.max(0, range.end - range.start), 0);
    for (const range of uncovered) {
      if (range.end <= range.start) continue;
      nextSession.archiveSummaryCoverage.push({
        startSampleIndex: range.start,
        endSampleIndex: range.end,
        tier: record.tier,
        elapsedStartMs: Number(record.elapsedStartMs) || 0
      });
    }
    // Signal distribution statistics cannot be separated into overlapping
    // and uncovered portions without the original waveform. Only roll a
    // summary into long-term daily statistics when its entire represented PPG
    // interval is new; keep partial/duplicate coverage metadata but do not
    // double-count its aggregate optical/motion statistics later.
    summaryOverlapDetected = summaryOriginalCount > 0 && uncoveredCount < summaryOriginalCount;
    summaryEligibleForDailyRollup = summaryOriginalCount > 0 && uncoveredCount === summaryOriginalCount;
    if (uncoveredCount > 0) {
      nextSession.sampleCount = (Number(nextSession.sampleCount) || 0) + uncoveredCount;
      nextSession.archiveOriginalSampleCount = (Number(nextSession.archiveOriginalSampleCount) || 0) + uncoveredCount;
    }
    if (summaryOverlapDetected) {
      nextSession.archiveSummaryOverlapCount = (Number(nextSession.archiveSummaryOverlapCount) || 0) + 1;
    }
    if (summaryEnd > summaryStart) {
      nextSession.archiveMaxSampleIndex = Math.max(Number(nextSession.archiveMaxSampleIndex) || 0, summaryEnd);
      nextSession.lastPpgSampleIndex = Math.max(Number(nextSession.lastPpgSampleIndex) || 0, summaryEnd);
    }
  }

  nextSession.archiveTierCounts[record.tier] = (nextSession.archiveTierCounts[record.tier] || 0) + 1;
  nextSession.archiveRecordCount = (Number(nextSession.archiveRecordCount) || 0) + 1;
  nextSession.lastArchiveSyncAt = Date.now();
  nextSession.rawDataStorageStatus = 'saved';
  nextSession.rawSampleDataAvailable = nextSession.archiveCoverage.length > 0;

  const storedSamples = duplicateRepresentation ? [] : ppgSamples.map((sample, index) => ({
    sampleIndex: Number.isFinite(sample.originalSampleIndex) ? sample.originalSampleIndex : sample.sampleIndex,
    red: sample.red,
    ir: sample.ir,
    timeSeconds: ((Number(record.elapsedStartMs) || 0) + index * 1000 / (fs || 1)) / 1000,
    sessionTimeSeconds: ((Number(record.elapsedStartMs) || 0) + index * 1000 / (fs || 1)) / 1000,
    archived: true
  }));
  const storedImu = duplicateRepresentation ? [] : imuSamples.map(sample => ({
    ...sample,
    timeSeconds: sample.elapsedMs / 1000,
    sessionTimeSeconds: sample.elapsedMs / 1000,
    archived: true
  }));

  const archiveSummary = record.summary ? {
    ...record.summary,
    aggregation: record.summary.aggregation || 'minute',
    elapsedStartMs: record.elapsedStartMs,
    sessionStartedAt: record.sessionStartedAt,
    deviceSessionId: record.deviceSessionId
  } : null;

  const assignedChunkNo = Math.max(Number(nextSession.lastChunkNo) + 1 || 0, Number(chunkNo) || 0);
  nextSession.lastChunkNo = assignedChunkNo;
  const chunk = {
    sessionId: Number(nextSession.id) || 0,
    chunkNo: assignedChunkNo,
    savedAt: Date.now(),
    samples: storedSamples,
    imuSamples: storedImu,
    resolution: duplicateRepresentation ? 'duplicate_representation' : (record.tier === 'raw' ? 'raw' : record.tier === 'medium' ? 'medium' : `${record.tier}_summary`),
    archiveTier: record.tier,
    archiveElapsedStartMs: Number(record.elapsedStartMs) || 0,
    archiveFirstPpgIndex: Number(record.firstPpgIndex) || 0,
    archivePpgCount: Number(record.ppgCount) || 0,
    archiveImuCount: Number(record.imuCount) || 0,
    archiveSampleRateHz: Number(record.sampleRateHz) || 0,
    deviceSessionId: Number(record.deviceSessionId),
    deviceRecordId: Number(record.recordId),
    deviceBlockKey: record.key,
    duplicateRepresentation: isWaveform ? duplicateRepresentation : summaryOverlapDetected,
    archiveSummaryEligibleForDailyRollup: record.summary ? summaryEligibleForDailyRollup : false,
    archiveSummaryOverlapDetected: record.summary ? summaryOverlapDetected : false,
    archiveSummary
  };

  return { session: nextSession, chunk };
}

export function createRecoveredSession(record, active = false, imuAvailable = true) {
  const startedAt = Number(record?.sessionStartedAt);
  return {
    startedAt: Number.isFinite(startedAt) && startedAt > 0 ? startedAt : Date.now(),
    endedAt: active ? null : Date.now(),
    durationSeconds: 0,
    deviceSessionId: Number(record?.deviceSessionId),
    deviceCaptureVersion: 'PulseFrame offline archive v1',
    sampleRate: 100,
    imuSampleRate: 25,
    imuAvailable: Boolean(imuAvailable),
    status: active ? 'recording' : 'interrupted',
    rawDataStorageStatus: 'recording',
    rawChunksSaved: 0,
    rawChunksFailed: 0,
    sampleCount: 0,
    missingSamples: 0,
    duplicateSamples: 0,
    packetCount: 0,
    imuSampleCount: 0,
    metrics: [],
    archiveCoverage: [],
    archiveTierCounts: {},
    archiveSummaryCounts: {},
    archiveSummaryCoverage: [],
    archiveRecordCount: 0,
    archiveOriginalSampleCount: 0,
    archiveImuSampleCount: 0,
    signalEvents: [],
    appVersion: '4.2.2'
  };
}
