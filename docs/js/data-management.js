export const BACKUP_FORMAT = 'pulseframe-local-backup';
export const BACKUP_SCHEMA_VERSION = 1;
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
    appVersion: '4.0.0',
    exportedAt,
    dataScope: 'local_sessions_and_unexpired_raw_samples',
    sessions: entries
  };
}

export function validateBackupPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('This file is not a valid PulseFrame backup.');
  }
  const isCurrentBackup = payload.format === BACKUP_FORMAT && payload.schemaVersion === BACKUP_SCHEMA_VERSION;
  const isLegacyBackup = payload.format === undefined && payload.schemaVersion === undefined && Array.isArray(payload.sessions);
  if (!isCurrentBackup && !isLegacyBackup) {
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
