export const BACKUP_FORMAT = 'pulseframe-local-backup';
export const BACKUP_SCHEMA_VERSION = 3;
export const ALLOWED_RAW_RETENTION_DAYS = Object.freeze([3, 7, 14, 30]);

export function normalizeRetentionDays(value, fallback = 7) {
  const parsed = Number(value);
  return ALLOWED_RAW_RETENTION_DAYS.includes(parsed) ? parsed : fallback;
}

export function classifyRawStorageStatus(savedChunks, failedChunks) {
  const saved = Math.max(0, Number(savedChunks) || 0);
  const failed = Math.max(0, Number(failedChunks) || 0);
  if (failed > 0) return saved > 0 ? 'partial' : 'not_saved';
  return saved > 0 ? 'saved' : 'no_samples';
}

export function buildBackupPayload(entries, exportedAt = new Date().toISOString()) {
  return {
    format: BACKUP_FORMAT,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    appVersion: '4.2.2',
    exportedAt,
    dataScope: 'local_sessions_raw_and_compacted_archive',
    sessions: entries
  };
}

export function validateBackupPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('This file is not a valid PulseFrame backup.');
  }
  const isCurrentBackup = payload.format === BACKUP_FORMAT && payload.schemaVersion === BACKUP_SCHEMA_VERSION;
  const isPreviousBackup = payload.format === BACKUP_FORMAT && [1, 2].includes(payload.schemaVersion);
  const isLegacyBackup = payload.format === undefined && payload.schemaVersion === undefined && Array.isArray(payload.sessions);
  if (!isCurrentBackup && !isPreviousBackup && !isLegacyBackup) {
    throw new Error(`Unsupported or unrecognized PulseFrame backup version: ${String(payload.schemaVersion ?? 'legacy/unknown')}.`);
  }
  if (!Array.isArray(payload.sessions)) {
    throw new Error('The backup does not contain a sessions list.');
  }

  const sessionIds = new Set();
  const chunkIds = new Set();
  for (const entry of payload.sessions) {
    const session = entry?.session;
    if (!session || typeof session !== 'object' || !Number.isSafeInteger(Number(session.id)) || Number(session.id) <= 0) {
      throw new Error('The backup contains a session with an invalid identifier.');
    }
    const sessionId = Number(session.id);
    if (sessionIds.has(sessionId)) throw new Error('The backup contains duplicate session identifiers.');
    sessionIds.add(sessionId);
    if (!Number.isFinite(Number(session.startedAt))) throw new Error('The backup contains a session with an invalid start time.');
    if (entry.chunks !== undefined && !Array.isArray(entry.chunks)) throw new Error('A session has an invalid raw-data list.');

    for (const chunk of entry.chunks || []) {
      if (!chunk || Number(chunk.sessionId) !== sessionId || !Number.isFinite(Number(chunk.chunkNo))) {
        throw new Error('The backup contains a raw-data block linked to the wrong session.');
      }
      if (!Array.isArray(chunk.samples) || !Array.isArray(chunk.imuSamples)) {
        throw new Error('The backup contains a malformed raw-data block.');
      }
      if (chunk.id !== undefined) {
        const id = Number(chunk.id);
        if (!Number.isSafeInteger(id) || id <= 0 || chunkIds.has(id)) {
          throw new Error('The backup contains invalid or duplicate raw-data identifiers.');
        }
        chunkIds.add(id);
      }
    }
  }

  return payload.sessions.map(entry => ({
    session: entry.session,
    chunks: entry.chunks || []
  }));
}

export function summarizeMovement(sessions) {
  const totals = new Map();
  for (const session of sessions) {
    const counts = session.motionSummary?.stateCounts || {};
    for (const [state, count] of Object.entries(counts)) {
      const normalized = String(state).toUpperCase();
      if (!Number.isFinite(Number(count)) || Number(count) <= 0) continue;
      totals.set(normalized, (totals.get(normalized) || 0) + Number(count));
    }
  }
  const total = [...totals.values()].reduce((sum, value) => sum + value, 0);
  return [...totals.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([state, count]) => ({ state, count, percent: total ? 100 * count / total : 0 }));
}

/** Compact detailed metric points older than the fine-grained retention window.
 * Daily aggregates preserve distributions and coverage without retaining every
 * two-second point indefinitely. */
export function rollupOldMetrics(session, cutoffMs) {
  const metrics = Array.isArray(session.metrics) ? session.metrics : [];
  const existing = Array.isArray(session.dailyAggregates) ? session.dailyAggregates : [];
  const byDay = new Map(existing.map(item => [item.day, { ...item, qualityCounts: { ...(item.qualityCounts || {}) } }]));
  const retained = [];

  for (const metric of metrics) {
    const elapsed = Number(metric.elapsedSeconds);
    const absoluteMs = Number.isFinite(elapsed) ? Number(session.startedAt) + elapsed * 1000 : Number.NaN;
    if (!Number.isFinite(absoluteMs) || absoluteMs >= cutoffMs) {
      retained.push(metric);
      continue;
    }
    const day = new Date(absoluteMs).toISOString().slice(0, 10);
    const row = byDay.get(day) || {
      day, metricCount: 0, hrCount: 0, qualifiedHrCount: 0, hrSum: 0, hrMin: null, hrMax: null,
      respiratoryCount: 0, respiratorySum: 0, stillHrCount: 0, stillHrSum: 0,
      qualityCounts: {}, sourceCounts: {}
    };
    row.metricCount++;
    if (Number.isFinite(metric.hr)) {
      row.hrCount++; row.hrSum += metric.hr;
      if (metric.quality !== 'POOR') row.qualifiedHrCount = (row.qualifiedHrCount || 0) + 1;
      row.hrMin = row.hrMin === null ? metric.hr : Math.min(row.hrMin, metric.hr);
      row.hrMax = row.hrMax === null ? metric.hr : Math.max(row.hrMax, metric.hr);
      if (metric.motionState === 'STATIONARY') { row.stillHrCount++; row.stillHrSum += metric.hr; }
    }
    if (Number.isFinite(metric.respiratoryRate) && metric.quality !== 'POOR') { row.respiratoryCount++; row.respiratorySum += metric.respiratoryRate; }
    const quality = String(metric.quality || 'UNKNOWN').toUpperCase();
    row.qualityCounts[quality] = (row.qualityCounts[quality] || 0) + 1;
    const source = String(metric.sourceResolution || 'live_raw');
    row.sourceCounts[source] = (row.sourceCounts[source] || 0) + 1;
    byDay.set(day, row);
  }

  const dailyAggregates = [...byDay.values()].map(row => ({
    ...row,
    meanHr: row.hrCount ? row.hrSum / row.hrCount : null,
    meanStillHr: row.stillHrCount ? row.stillHrSum / row.stillHrCount : null,
    meanRespiratoryRate: row.respiratoryCount ? row.respiratorySum / row.respiratoryCount : null
  })).sort((a, b) => a.day.localeCompare(b.day));

  return { metrics: retained, dailyAggregates, compactedMetricCount: metrics.length - retained.length };
}


/** Merge a compact device optical/motion summary into a phone-side daily row.
 * Callers commit this updated session and delete source chunks atomically in
 * IndexedDB, so persistent per-record de-duplication keys are unnecessary. */
export function addDailySignalSummary(session, summary, day) {
  if (!session || !summary || !day) return session;

  const rows = Array.isArray(session.dailySignalAggregates)
    ? session.dailySignalAggregates : (session.dailySignalAggregates = []);
  let row = rows.find(item => item.day === day);
  if (!row) {
    row = {
      day, summaryCount: 0, ppgCount: 0, imuCount: 0,
      redSum: 0, redSecondMomentSum: 0, redMin: null, redMax: null,
      irSum: 0, irSecondMomentSum: 0, irMin: null, irMax: null,
      accelSquareSum: 0, gyroSquareSum: 0
    };
    rows.push(row);
  }

  const ppgCount = Math.max(0, Number(summary.ppgCount) || 0);
  const imuCount = Math.max(0, Number(summary.imuCount) || 0);
  const redMean = Number(summary.redMean);
  const redStd = Number(summary.redStd);
  const irMean = Number(summary.irMean);
  const irStd = Number(summary.irStd);
  if (ppgCount > 0 && Number.isFinite(redMean) && Number.isFinite(irMean)) {
    row.redSum += redMean * ppgCount;
    row.redSecondMomentSum += ((Number.isFinite(redStd) ? redStd ** 2 : 0) + redMean ** 2) * ppgCount;
    row.irSum += irMean * ppgCount;
    row.irSecondMomentSum += ((Number.isFinite(irStd) ? irStd ** 2 : 0) + irMean ** 2) * ppgCount;
    const redMin = Number(summary.redMin), redMax = Number(summary.redMax);
    const irMin = Number(summary.irMin), irMax = Number(summary.irMax);
    if (Number.isFinite(redMin)) row.redMin = row.redMin === null ? redMin : Math.min(row.redMin, redMin);
    if (Number.isFinite(redMax)) row.redMax = row.redMax === null ? redMax : Math.max(row.redMax, redMax);
    if (Number.isFinite(irMin)) row.irMin = row.irMin === null ? irMin : Math.min(row.irMin, irMin);
    if (Number.isFinite(irMax)) row.irMax = row.irMax === null ? irMax : Math.max(row.irMax, irMax);
  }
  if (imuCount > 0) {
    const accel = Number(summary.accelDynamicRmsMg);
    const gyro = Number(summary.gyroRmsDpsX10) / 10;
    if (Number.isFinite(accel)) row.accelSquareSum += accel ** 2 * imuCount;
    if (Number.isFinite(gyro)) row.gyroSquareSum += gyro ** 2 * imuCount;
  }
  row.summaryCount++;
  row.ppgCount += ppgCount;
  row.imuCount += imuCount;
  row.meanRed = row.ppgCount ? row.redSum / row.ppgCount : null;
  row.stdRed = row.ppgCount ? Math.sqrt(Math.max(0, row.redSecondMomentSum / row.ppgCount - row.meanRed ** 2)) : null;
  row.meanIr = row.ppgCount ? row.irSum / row.ppgCount : null;
  row.stdIr = row.ppgCount ? Math.sqrt(Math.max(0, row.irSecondMomentSum / row.ppgCount - row.meanIr ** 2)) : null;
  row.meanAccelDynamicRmsMg = row.imuCount ? Math.sqrt(row.accelSquareSum / row.imuCount) : null;
  row.meanGyroRmsDps = row.imuCount ? Math.sqrt(row.gyroSquareSum / row.imuCount) : null;
  return session;
}
