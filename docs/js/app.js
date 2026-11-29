import { PulseFrameBle } from './ble.js';
import {
  openDatabase, createSession, updateSession, updateSessionAndDeleteChunks, addChunk,
  getAllSessions, getSession, getSessionChunks,
  findSessionByDeviceSessionId, commitDeviceArchiveRecord,
  deleteSession, deleteSessionChunks, getStorageEstimate, requestPersistentStorage, replaceAllData
} from './database.js';
import { PpgProcessor } from './processor.js';
import { ContactMonitor, CONTACT_STATUS } from './contact-monitor.js';
import { MotionProcessor, normalizeImuPayload, associateNearestMotionSample, hasFutureMotionBracket } from './motion.js';
import { drawTrend } from './charts.js';
import { inspectSampleIndex, summarizeSession } from './session-validation.js';
import {
  buildBackupPayload, normalizeRetentionDays, validateBackupPayload,
  summarizeMovement, classifyRawStorageStatus, rollupOldMetrics, addDailySignalSummary
} from './data-management.js';
import { buildArchiveImport, createRecoveredSession } from './archive-import.js';

const SAMPLE_RATE = 100;
const PERSIST_CHUNK_SIZE = 250;
const IMU_FUTURE_WAIT_MS = 22;
const IMU_ASSOCIATION_TIMEOUT_MS = 250;
const MAX_PPG_IMU_ASSOCIATION_MS = 65;
const APP_VERSION = '4.2.2';
const RAW_RETENTION_KEY = 'pulseframe.rawRetentionDays';

const $ = id => document.getElementById(id);
const state = {
  ble: null,
  connected: false,
  recording: false,
  stopInProgress: false,
  activeSession: null,
  sessionStartWallTime: 0,
  ppgStreamOffsetMs: null,
  ppgSyncReceived: false,
  pendingPpgPacketsBeforeSync: [],
  pendingSamples: [],
  pendingImuSamples: [],
  pendingPpgMotionAssociations: [],
  pendingPpgMetricAssociations: [],
  latestImuElapsedMs: null,
  nextChunkNo: 0,
  writeQueue: Promise.resolve(),
  rawChunksSaved: 0,
  rawChunksFailed: 0,
  rawStorageWriteFailed: false,
  processor: new PpgProcessor(SAMPLE_RATE),
  contactMonitor: new ContactMonitor(SAMPLE_RATE),
  motionProcessor: new MotionProcessor(25),
  lastMotionMetric: null,
  motionHistory: [],
  imuLastElapsedMs: null,
  imuMissingSamples: 0,
  imuDuplicateSamples: 0,
  imuInvalidSamples: 0,
  lastContactStatus: CONTACT_STATUS.WARMING_UP,
  contactEvents: [],
  activeContactEvent: null,
  lastExpectedIndex: null,
  missingSamples: 0,
  duplicateSamples: 0,
  invalidSampleRecords: 0,
  packetCount: 0,
  lastMetricPersistAt: 0,
  currentDetailId: null,
  error: '',
  archiveSyncInProgress: false,
  archiveDeviceStatus: null,
  pendingLivePackets: [],
  pendingLiveImuPackets: [],
  archiveQueueOverflow: false,
  lastArchiveSyncRecords: 0
};

let durationTimer = null;
let chartFramePending = false;

function setText(id, value) {
  const el = $(id);
  if (el) el.textContent = value;
}

function setError(message = '') {
  state.error = message;
  setText('errorMessage', message);
}

function updateConnectionUi(connected, deviceName = 'PulseFrame') {
  state.connected = connected;
  $('connectionPill').classList.toggle('connected', connected);
  setText('connectionText', connected ? deviceName : 'Not connected');
  $('connectButton').disabled = connected;
  $('disconnectButton').disabled = !connected;
  $('startButton').disabled = !connected || state.recording;
  $('stopButton').disabled = !state.recording || !connected || state.stopInProgress || state.archiveSyncInProgress;
  if (!connected) {
    setText('streamStatus', 'Waiting for device');
    setText('imuAvailabilityFoot', 'Connect PulseFrame to check the MPU6050');
  }
}

function updateRecordingUi() {
  $('startButton').disabled = !state.connected || state.recording;
  $('stopButton').disabled = !state.recording || !state.connected || state.stopInProgress || state.archiveSyncInProgress;
  $('stopButton').textContent = state.stopInProgress ? 'Stopping…' : (state.archiveSyncInProgress ? 'Syncing…' : 'Stop');
  $('recordingBadge').textContent = state.recording ? 'MONITORING' : 'READY';
  $('recordingBadge').classList.toggle('recording', state.recording);
  const streamLabel = state.ble?.imuAvailable ? 'PulseFrame connected' : 'Movement sensing unavailable';
  setText('streamStatus', state.recording ? streamLabel : (state.connected ? 'Connected · ready' : 'Waiting for device'));
}

function scheduleLiveChart() {
  if (chartFramePending) return;
  chartFramePending = true;
  requestAnimationFrame(() => {
    chartFramePending = false;
    const points = (state.activeSession?.metrics || [])
      .filter(metric => Number.isFinite(metric.hr) && metric.quality !== 'POOR')
      .map(metric => ({ hr: metric.hr }));
    drawTrend($('liveChart'), points.slice(-90));
  });
}



function friendlyMotionState(value) {
  const labels = {
    CALIBRATING: 'Calibrating',
    WARMING_UP: 'Warming up',
    STATIONARY: 'Still',
    LOW_LEVEL_MOTION: 'Light movement',
    GENERAL_MOTION: 'Moving',
    WALKING_LIKE: 'Walking',
    UNAVAILABLE: 'Unavailable'
  };
  return labels[value] || (value ? String(value).toLowerCase().replaceAll('_', ' ') : '--');
}

function updateMotionUi(metric, connected = state.connected) {
  if (!connected) {
    setText('motionStateValue', '--');
    setText('imuAvailabilityFoot', 'Connect your glasses to infer movement');
    return;
  }
  if (!state.ble?.imuAvailable) {
    setText('motionStateValue', 'Unavailable');
    setText('imuAvailabilityFoot', 'Movement sensor not detected');
    return;
  }
  if (!metric) {
    setText('motionStateValue', 'Warming up');
    setText('imuAvailabilityFoot', 'Movement is inferred automatically');
    return;
  }
  setText('motionStateValue', friendlyMotionState(metric.state));
  setText('imuAvailabilityFoot', 'Inferred automatically from glasses movement');
  const card = $('motionStateCard');
  if (card) {
    card.classList.toggle('motion-active', metric.state && !['STATIONARY', 'CALIBRATING', 'WARMING_UP'].includes(metric.state));
    card.classList.toggle('motion-rest', metric.state === 'STATIONARY');
  }
}

function processImuPacket(packet) {
  if (state.archiveSyncInProgress) {
    if (state.pendingLiveImuPackets.length < 4000) state.pendingLiveImuPackets.push(packet);
    else state.archiveQueueOverflow = true;
    return;
  }
  if (!state.recording || !state.activeSession) return;
  // IMU protocol v1 sends one sample per 20-byte notification.
  // Normalize both a single decoded sample and a future batch envelope.
  const imuSamples = normalizeImuPayload(packet);
  for (const sample of imuSamples) {
    if (!Number.isFinite(sample.elapsedMs) || sample.elapsedMs < 0) {
      state.imuInvalidSamples++;
      continue;
    }
    if (state.imuLastElapsedMs !== null) {
      const delta = sample.elapsedMs - state.imuLastElapsedMs;
      if (delta <= 0) {
        state.imuDuplicateSamples++;
        continue;
      }
      // Firmware targets 25 Hz (40 ms). Allow notification jitter; record a
      // discontinuity only when the elapsed-time delta exceeds 1.5 periods.
      if (delta > 60) {
        const missing = Math.max(1, Math.round(delta / 40) - 1);
        state.imuMissingSamples += missing;
        state.activeSession.signalEvents.push({
          type: 'imu_sample_gap',
          startTimeSeconds: state.imuLastElapsedMs / 1000,
          endTimeSeconds: sample.elapsedMs / 1000,
          durationSeconds: delta / 1000,
          missingSamples: missing,
          reason: 'IMU notification elapsed-time discontinuity; rolling motion window reset (session baseline preserved)'
        });
        // A gap invalidates a still-in-progress 5 s stationary calibration:
        // restart it from a fresh contiguous block. Once calibrated, preserve
        // the accepted baseline and only rebuild the rolling feature window.
        const motionCalibrationInProgress =
          state.motionProcessor.snapshot()?.baselineStatus === 'CALIBRATING';
        if (motionCalibrationInProgress) {
          state.motionProcessor.restartCalibration();
        } else {
          state.motionProcessor.resetWindow();
        }
        state.lastMotionMetric = null;
        // Keep timestamped IMU history across a short gap. The motion feature
        // window is reset, but retaining samples on both sides lets queued PPG
        // samples select the nearest real IMU timestamp instead of losing all
        // neighbouring context. The gap is still recorded as an integrity event.
        updateMotionUi(null);
      }
    }
    state.imuLastElapsedMs = sample.elapsedMs;
    state.latestImuElapsedMs = sample.elapsedMs;

    const motion = state.motionProcessor.push({
      elapsedMs: sample.elapsedMs,
      axMg: sample.axMg,
      ayMg: sample.ayMg,
      azMg: sample.azMg,
      gxDps: sample.gxDpsX10 / 10,
      gyDps: sample.gyDpsX10 / 10,
      gzDps: sample.gzDpsX10 / 10
    });
    if (motion.accepted === false) {
      state.imuDuplicateSamples++;
      continue;
    }

    const stored = {
      elapsedMs: sample.elapsedMs,
      timeSeconds: sample.elapsedMs / 1000,
      sessionTimeSeconds: sample.elapsedMs / 1000,
      axMg: sample.axMg,
      ayMg: sample.ayMg,
      azMg: sample.azMg,
      gxDpsX10: sample.gxDpsX10,
      gyDpsX10: sample.gyDpsX10,
      gzDpsX10: sample.gzDpsX10,
      motionState: motion.state,
      motionScore: motion.motionScore,
      accelDynamicRmsMg: motion.accelDynamicRmsMg,
      gyroDynamicRmsDps: motion.gyroDynamicRmsDps,
      walkingPeriodicity: motion.walkingPeriodicity,
      walkingFrequencyHz: motion.walkingFrequencyHz,
      baselineStatus: motion.baselineStatus,
      stationaryAccelLimitMg: motion.stationaryAccelLimitMg,
      stationaryGyroLimitDps: motion.stationaryGyroLimitDps
    };
    state.pendingImuSamples.push(stored);
    state.activeSession.imuSampleCount = (state.activeSession.imuSampleCount || 0) + 1;
    state.activeSession.imuMissingSamples = state.imuMissingSamples;
    state.activeSession.imuDuplicateSamples = state.imuDuplicateSamples;
    state.activeSession.imuInvalidSamples = state.imuInvalidSamples;
    state.lastMotionMetric = motion;
    state.activeSession.motionCalibration = {
      status: motion.baselineStatus,
      baseline: motion.baseline || null,
      stationaryAccelLimitMg: motion.stationaryAccelLimitMg,
      stationaryGyroLimitDps: motion.stationaryGyroLimitDps,
      calibrationProgress: motion.calibrationProgress
    };
    state.motionHistory.push({
      elapsedMs: sample.elapsedMs,
      motionState: motion.state,
      motionScore: motion.motionScore,
      accelDynamicRmsMg: motion.accelDynamicRmsMg,
      gyroDynamicRmsDps: motion.gyroDynamicRmsDps,
      baselineStatus: motion.baselineStatus
    });
    if (state.motionHistory.length > 512) state.motionHistory.shift();

    // Delay PPG/IMU association until a future 25 Hz sample has arrived. This
    // avoids the systematic past-only bias caused by asynchronous BLE event
    // delivery (PPG=100 Hz, IMU=25 Hz).
    flushPendingPpgMotionAssociations(false);

    if (Number.isFinite(motion.motionScore)) {
      state.activeSession.motionScoreSum = (state.activeSession.motionScoreSum || 0) + motion.motionScore;
      state.activeSession.motionMetricCount = (state.activeSession.motionMetricCount || 0) + 1;
      if (!['STATIONARY', 'CALIBRATING', 'WARMING_UP'].includes(motion.state)) {
        state.activeSession.movingImuSamples = (state.activeSession.movingImuSamples || 0) + 1;
      }
      if (Number.isFinite(motion.accelDynamicRmsMg)) {
        state.activeSession.accelDynamicRmsSum = (state.activeSession.accelDynamicRmsSum || 0) + motion.accelDynamicRmsMg;
        state.activeSession.accelDynamicRmsCount = (state.activeSession.accelDynamicRmsCount || 0) + 1;
      }
      if (Number.isFinite(motion.gyroDynamicRmsDps)) {
        state.activeSession.gyroDynamicRmsSum = (state.activeSession.gyroDynamicRmsSum || 0) + motion.gyroDynamicRmsDps;
        state.activeSession.gyroDynamicRmsCount = (state.activeSession.gyroDynamicRmsCount || 0) + 1;
      }
      const counts = state.activeSession.motionStateCounts || (state.activeSession.motionStateCounts = {});
      counts[motion.state] = (counts[motion.state] || 0) + 1;
    }

    updateMotionUi(motion);
  
    if (state.pendingImuSamples.length >= 64) flushSamples();
  }
}

function applyMotionAssociation(targetElapsedMs, target, kind) {
  const session = state.activeSession;
  const canAlign = Boolean(
    session?.imuAvailable &&
    session?.ppgSyncReceived &&
    session?.ppgImuAlignmentStatus === 'firmware_shared_stream_clock_v1'
  );
  const associated = canAlign
    ? associateNearestMotionSample(targetElapsedMs, state.motionHistory, MAX_PPG_IMU_ASSOCIATION_MS)
    : null;
  const ageMs = associated ? Math.abs(associated.timeDeltaMs) : null;

  if (kind === 'sample') {
    target.motionElapsedMs = associated?.elapsedMs ?? null;
    target.motionAgeMs = ageMs;
    target.motionTimeDeltaMs = associated?.timeDeltaMs ?? null;
    target.motionScore = Number.isFinite(associated?.motionScore) ? associated.motionScore : null;
    target.motionState = associated?.motionState || null;
    target.motionAssociationStatus = associated ? 'MATCHED' : (canAlign ? 'NO_NEARBY_IMU' : 'NOT_AVAILABLE');
  } else {
    target.motionScore = Number.isFinite(associated?.motionScore) ? associated.motionScore : null;
    target.motionState = associated?.motionState || (canAlign ? 'IMU_NOT_ALIGNED' : 'IMU_NOT_AVAILABLE');
    target.motionElapsedMs = associated?.elapsedMs ?? null;
    target.motionAgeMs = ageMs;
    target.motionTimeDeltaMs = associated?.timeDeltaMs ?? null;
    target.accelDynamicRmsMg = associated?.accelDynamicRmsMg ?? null;
    target.gyroDynamicRmsDps = associated?.gyroDynamicRmsDps ?? null;
    target.motionAssociationStatus = associated ? 'MATCHED' : (canAlign ? 'NO_NEARBY_IMU' : 'NOT_AVAILABLE');
  }

  if (canAlign) {
    if (associated) {
      session.alignedPpgSamples = (session.alignedPpgSamples || 0) + (kind === 'sample' ? 1 : 0);
      if (kind === 'sample') {
        session.motionAssociationAgeSumMs = (session.motionAssociationAgeSumMs || 0) + ageMs;
        session.motionAssociationAgeCount = (session.motionAssociationAgeCount || 0) + 1;
        session.motionAssociationAgeMaxMs = Math.max(session.motionAssociationAgeMaxMs || 0, ageMs);
      }
    } else if (kind === 'sample') {
      session.unalignedPpgSamples = (session.unalignedPpgSamples || 0) + 1;
    }
  }
}

function flushPendingPpgMotionAssociations(force = false) {
  if (!state.activeSession) return;
  const latest = state.latestImuElapsedMs;

  while (state.pendingPpgMotionAssociations.length) {
    const item = state.pendingPpgMotionAssociations[0];
    const hasFutureBracket = hasFutureMotionBracket(item.elapsedMs, latest, IMU_FUTURE_WAIT_MS, force);
    const timedOut = Number.isFinite(item.queuedAtPerfMs) && performance.now() - item.queuedAtPerfMs >= IMU_ASSOCIATION_TIMEOUT_MS;
    if (!force && !hasFutureBracket && !timedOut) break;
    state.pendingPpgMotionAssociations.shift();
    applyMotionAssociation(item.elapsedMs, item.row, 'sample');
    state.pendingSamples.push(item.row);
  }

  while (state.pendingPpgMetricAssociations.length) {
    const item = state.pendingPpgMetricAssociations[0];
    const hasFutureBracket = hasFutureMotionBracket(item.elapsedMs, latest, IMU_FUTURE_WAIT_MS, force);
    const timedOut = Number.isFinite(item.queuedAtPerfMs) && performance.now() - item.queuedAtPerfMs >= IMU_ASSOCIATION_TIMEOUT_MS;
    if (!force && !hasFutureBracket && !timedOut) break;
    state.pendingPpgMetricAssociations.shift();
    applyMotionAssociation(item.elapsedMs, item.metric, 'metric');
    state.activeSession.metrics.push(item.metric);
  }

  if (state.pendingSamples.length >= PERSIST_CHUNK_SIZE || state.pendingImuSamples.length >= 64) {
    flushSamples();
  }
}

function processPpgSync(sync) {
  if (!state.recording || !state.activeSession || !Number.isFinite(sync?.firstSampleElapsedMs)) return;
  if (state.ppgSyncReceived) return;
  state.ppgStreamOffsetMs = sync.firstSampleElapsedMs;
  state.ppgSyncReceived = true;
  state.activeSession.ppgStreamOffsetMs = sync.firstSampleElapsedMs;
  state.activeSession.ppgImuAlignmentStatus = 'firmware_shared_stream_clock_v1';
  state.activeSession.ppgSyncReceived = true;
  state.activeSession.ppgSyncSource = sync.source || 'notification';
  setText('recordingNote', 'Sensors synchronised. Keep your glasses and head still briefly while the signal settles.');
  const pending = state.pendingPpgPacketsBeforeSync.splice(0);
  for (const packet of pending) processPacket(packet);
}

function ppgElapsedMsForSample(sampleIndex) {
  return (state.ppgStreamOffsetMs ?? 0) + (sampleIndex * 1000 / SAMPLE_RATE);
}


function updateMetricUi(metric) {
  if (!metric) return;
  setText('hrValue', Number.isFinite(metric.hr) ? String(Math.round(metric.hr)) : '--');
  setText('qualityValue', metric.quality || '--');
  const qualityCopy = {
    GOOD: 'Clear signal',
    FAIR: 'Usable with some noise',
    POOR: 'Move or adjust the glasses'
  };
  setText('qualityFoot', qualityCopy[metric.quality] || 'Checking signal quality');
  setText('hrFoot', Number.isFinite(metric.hr) ? 'Estimated from a quality-checked signal' : 'Waiting for a stable pulse signal');
  setText('contactValue', friendlyContactStatus(metric.contactStatus || 'WARMING_UP'));
  setText('contactFoot', friendlyContactReason(metric.contactReason));
  setText('respValue', Number.isFinite(metric.respiratoryRate) ? metric.respiratoryRate.toFixed(1) : '--');
  setText('respFoot', Number.isFinite(metric.respiratoryRate)
    ? 'Exploratory estimate from pulse modulation'
    : 'Needs a longer period of usable signal');
}

function friendlyContactStatus(status) {
  const labels = {
    GOOD: 'Good', WARMING_UP: 'Checking', CONTACT_SUSPECT: 'Adjust fit',
    CONTACT_LOST: 'No contact', RED_CHANNEL_SUSPECT: 'Check fit',
    RED_CHANNEL_WEAK: 'Check fit', IR_CHANNEL_SUSPECT: 'Check fit',
    IR_CHANNEL_WEAK: 'Check fit', DATA_INVALID: 'Signal unavailable'
  };
  return labels[status] || 'Checking';
}

function friendlyContactReason(reason) {
  const text = String(reason || '').toLowerCase();
  if (text.includes('contact')) return 'Keep the sensor gently and steadily against the intended skin area';
  if (text.includes('weak') || text.includes('channel')) return 'Adjust the glasses for a steadier optical signal';
  if (text.includes('baseline') || text.includes('warm')) return 'Checking sensor contact';
  return 'Automatic optical contact check';
}

function updateContactUi(contact) {
  if (!contact) return;
  const value = contact.status.replaceAll('_', ' ');
  setText('contactValue', value);
  setText('contactFoot', contact.reason || 'Optical contact check');
  const card = $('contactCard');
  if (card) {
    const bad = [CONTACT_STATUS.CONTACT_LOST, CONTACT_STATUS.IR_CHANNEL_WEAK, CONTACT_STATUS.DATA_INVALID].includes(contact.status);
    const warn = [CONTACT_STATUS.CONTACT_SUSPECT, CONTACT_STATUS.RED_CHANNEL_SUSPECT, CONTACT_STATUS.RED_CHANNEL_WEAK, CONTACT_STATUS.IR_CHANNEL_SUSPECT].includes(contact.status);
    card.classList.toggle('contact-bad', bad);
    card.classList.toggle('contact-warn', warn);
  }
}

function closeActiveContactEvent(endSampleIndex) {
  if (!state.activeContactEvent || !state.activeSession) return;
  const event = state.activeContactEvent;
  event.endSampleIndex = Number.isFinite(endSampleIndex) ? endSampleIndex : event.startSampleIndex;
  event.endTimeSeconds = ppgElapsedMsForSample(event.endSampleIndex) / 1000;
  event.durationSeconds = Math.max(0, event.endTimeSeconds - event.startTimeSeconds);
  state.activeSession.signalEvents.push(event);
  state.activeContactEvent = null;
}

function handleContactTransition(contact, sampleIndex) {
  const previous = state.lastContactStatus;
  if (contact.status === previous) return;

  if (state.activeContactEvent) closeActiveContactEvent(sampleIndex - 1);

  if (![CONTACT_STATUS.GOOD, CONTACT_STATUS.WARMING_UP, CONTACT_STATUS.CONTACT_SUSPECT, CONTACT_STATUS.RED_CHANNEL_SUSPECT, CONTACT_STATUS.IR_CHANNEL_SUSPECT].includes(contact.status)) {
    const type = contact.status === CONTACT_STATUS.CONTACT_LOST ? 'contact_lost'
      : contact.status === CONTACT_STATUS.RED_CHANNEL_WEAK ? 'red_channel_weak'
      : contact.status === CONTACT_STATUS.IR_CHANNEL_WEAK ? 'ir_channel_weak'
      : 'invalid_optical_data';
    const startIndex = Number.isFinite(contact.eventStartSampleIndex)
      ? contact.eventStartSampleIndex : sampleIndex;
    state.activeContactEvent = {
      type,
      status: contact.status,
      startSampleIndex: startIndex,
      startTimeSeconds: ppgElapsedMsForSample(startIndex) / 1000,
      endSampleIndex: null,
      endTimeSeconds: null,
      durationSeconds: null,
      reason: contact.reason
    };
    // Retroactively annotate samples still waiting in the current IndexedDB chunk.
    let retroContactLost = 0;
    let retroRedWeak = 0;
    let retroIrWeak = 0;
    for (const row of state.pendingSamples) {
      if (row.sampleIndex >= startIndex) {
        if (contact.status === CONTACT_STATUS.CONTACT_LOST && row.contactStatus !== CONTACT_STATUS.CONTACT_LOST) retroContactLost++;
        if (contact.status === CONTACT_STATUS.RED_CHANNEL_WEAK && row.contactStatus !== CONTACT_STATUS.RED_CHANNEL_WEAK) retroRedWeak++;
        if (contact.status === CONTACT_STATUS.IR_CHANNEL_WEAK && row.contactStatus !== CONTACT_STATUS.IR_CHANNEL_WEAK) retroIrWeak++;
        row.contactStatus = contact.status;
        row.validForHr = contact.validForHr;
        row.validForSpo2 = contact.validForSpo2;
      }
    }
    if (state.activeSession) {
      state.activeSession.contactLostSamples = (state.activeSession.contactLostSamples || 0) + retroContactLost;
      state.activeSession.redWeakSamples = (state.activeSession.redWeakSamples || 0) + retroRedWeak;
      state.activeSession.irWeakSamples = (state.activeSession.irWeakSamples || 0) + retroIrWeak;
    }
  }

  // Any optical-status transition invalidates the previous DSP window so a
  // mixed good/bad segment cannot contribute to a new HR or RED/IR estimate.
  state.processor.reset();
  updateContactUi(contact);
  {
    const qualityLabel = contact.status === CONTACT_STATUS.CONTACT_LOST ? 'CONTACT LOST'
      : contact.status === CONTACT_STATUS.WARMING_UP ? 'WARMING UP'
      : 'REACQUIRING';
    updateMetricUi({
      hr: null,
      quality: qualityLabel,
      qualityScore: null,
      consensusStatus: 'contact_or_channel_revalidation',
      contactStatus: contact.status,
      contactReason: contact.reason,
      acDcProxyPercent: null,
      ratioOfRatios: null,
      spo2QualityEligible: false,
      spo2Status: contact.status.toLowerCase(),
      respiratoryRate: null,
      respiratoryStatus: 'contact_or_channel_revalidation'
    });
  }
  state.lastContactStatus = contact.status;
}

function enqueueChunk(samples, imuSamples = []) {
  if (!state.activeSession || (samples.length === 0 && imuSamples.length === 0)) return state.writeQueue;
  const chunk = {
    sessionId: state.activeSession.id,
    chunkNo: state.nextChunkNo++,
    savedAt: Date.now(),
    resolution: 'live_raw',
    samples,
    imuSamples
  };
  state.activeSession.lastChunkNo = chunk.chunkNo;
  state.writeQueue = state.writeQueue.then(async () => {
    if (state.rawStorageWriteFailed) {
      state.rawChunksFailed++;
      return;
    }
    try {
      await addChunk(chunk);
      state.rawChunksSaved++;
    } catch (error) {
      state.rawStorageWriteFailed = true;
      state.rawChunksFailed++;
      console.error('IndexedDB chunk save failed:', error);
      const message = `Local storage could not save raw samples: ${error.message}. Stop monitoring and export a backup before continuing.`;
      setError(message);
      setText('recordingNote', 'Storage problem: live estimates may continue, but new raw samples are no longer being saved. Stop monitoring and check phone storage.');
    }
  });
  return state.writeQueue;
}

function flushSamples() {
  if (!state.pendingSamples.length && !state.pendingImuSamples.length) return state.writeQueue;
  const samples = state.pendingSamples.splice(0, state.pendingSamples.length);
  const imuSamples = state.pendingImuSamples.splice(0, state.pendingImuSamples.length);
  return enqueueChunk(samples, imuSamples);
}

function persistSessionMetadata() {
  if (!state.activeSession) return Promise.resolve();
  const snapshot = { ...state.activeSession, metrics: [...state.activeSession.metrics] };
  state.writeQueue = state.writeQueue.then(() => updateSession(snapshot)).catch(error => {
    console.error('Session metadata save failed:', error);
    setError('Could not update session metadata: ' + error.message);
  });
  return state.writeQueue;
}

function processPacket(packet) {
  if (state.archiveSyncInProgress) {
    if (state.pendingLivePackets.length < 4000) state.pendingLivePackets.push(packet);
    else state.archiveQueueOverflow = true;
    return;
  }
  if (!state.recording || !state.activeSession) return;
  if (state.ble?.ppgSyncAvailable && !state.ppgSyncReceived) {
    // The new firmware sends the first-sample timestamp before the first PPG
    // data notification. Hold early data until the common stream-time offset is known.
    state.pendingPpgPacketsBeforeSync.push(packet);
    if (state.pendingPpgPacketsBeforeSync.length > 100) {
      state.activeSession.ppgImuAlignmentStatus = 'sync_notification_missing';
      state.pendingPpgPacketsBeforeSync.shift();
    }
    return;
  }
  state.packetCount++;

  for (const sample of packet.samples) {
    const continuity = inspectSampleIndex(state.lastExpectedIndex, sample.sampleIndex);
    if (continuity.action === 'invalid') {
      state.invalidSampleRecords++;
      state.activeSession.invalidSampleRecords = state.invalidSampleRecords;
      state.activeSession.signalEvents.push({
        type: 'invalid_sample_index',
        startTimeSeconds: Number.isFinite(state.lastExpectedIndex) ? ppgElapsedMsForSample(state.lastExpectedIndex) / 1000 : 0,
        endTimeSeconds: Number.isFinite(state.lastExpectedIndex) ? ppgElapsedMsForSample(state.lastExpectedIndex) / 1000 : 0,
        durationSeconds: 0,
        reason: 'Received sample has a negative or non-integer sample index'
      });
      continue;
    }
    if (continuity.action === 'duplicate_or_stale') {
      state.duplicateSamples++;
      continue;
    }
    if (continuity.action === 'accept_after_gap') {
      const gap = continuity.missing;
      state.missingSamples += gap;
      state.activeSession.signalEvents.push({
        type: 'sample_gap',
        startSampleIndex: state.lastExpectedIndex,
        endSampleIndex: sample.sampleIndex,
        startTimeSeconds: ppgElapsedMsForSample(state.lastExpectedIndex) / 1000,
        endTimeSeconds: ppgElapsedMsForSample(sample.sampleIndex) / 1000,
        durationSeconds: gap / SAMPLE_RATE,
        missingSamples: gap,
        reason: 'BLE sample-index discontinuity'
      });
      state.processor.reset();
      setText('recordingNote', 'A temporary data gap was detected. Pulse estimates will resume when the signal stabilises.');
    }

    const contact = state.contactMonitor.push(sample.red, sample.ir, sample.sampleIndex);
    handleContactTransition(contact, sample.sampleIndex);

    const validForHr = contact.validForHr;
    const validForSpo2 = contact.validForSpo2;
    state.activeSession.contactStatus = contact.status;
    if (contact.status === CONTACT_STATUS.CONTACT_LOST) state.activeSession.contactLostSamples++;
    if (contact.status === CONTACT_STATUS.RED_CHANNEL_WEAK) state.activeSession.redWeakSamples++;
    if (contact.status === CONTACT_STATUS.IR_CHANNEL_WEAK) state.activeSession.irWeakSamples++;
    if (!validForHr) state.activeSession.hrInvalidSamples++;
    if (!validForSpo2) state.activeSession.spo2InvalidSamples++;

    const processed = validForHr
      ? state.processor.push(sample.red, sample.ir, sample.sampleIndex, contact.status)
      : { redFiltered: 0, irFiltered: 0, metric: null };

    const ppgElapsedMs = ppgElapsedMsForSample(sample.sampleIndex);
    const ppgTimeSeconds = ppgElapsedMs / 1000;
    const ppgRow = {
      sampleIndex: sample.sampleIndex,
      timeSeconds: ppgTimeSeconds,
      relativeTimeSeconds: sample.sampleIndex / SAMPLE_RATE,
      ppgStreamOffsetMs: state.ppgStreamOffsetMs ?? 0,
      red: sample.red,
      ir: sample.ir,
      contactStatus: contact.status,
      validForHr,
      validForSpo2,
      motionElapsedMs: null,
      motionAgeMs: null,
      motionTimeDeltaMs: null,
      motionScore: null,
      motionState: null,
      motionAssociationStatus: 'PENDING'
    };
    if (state.activeSession.imuAvailable && state.activeSession.ppgSyncReceived) {
      state.pendingPpgMotionAssociations.push({ elapsedMs: ppgElapsedMs, row: ppgRow, queuedAtPerfMs: performance.now() });
      flushPendingPpgMotionAssociations(false);
    } else {
      applyMotionAssociation(ppgElapsedMs, ppgRow, 'sample');
      state.pendingSamples.push(ppgRow);
    }
    state.activeSession.sampleCount++;

    if (processed.metric) {
      const metric = {
        elapsedSeconds: ppgTimeSeconds,
        hr: processed.metric.hr,
        candidateHr: processed.metric.candidateHr,
        quality: processed.metric.quality,
        qualityScore: processed.metric.qualityScore,
        qualityComponents: processed.metric.qualityComponents || null,
        consensusStatus: processed.metric.consensusStatus,
        agreeingMethods: processed.metric.agreeingMethods,
        detectorHr: processed.metric.detectorHr,
        eventAgreement: processed.metric.eventAgreement,
        selectedDetector: processed.metric.selectedDetector,
        contactStatus: contact.status,
        contactReason: contact.reason,
        acDcProxyPercent: processed.metric.acDcProxyPercent,
        ratioOfRatios: processed.metric.ratioOfRatios,
        ratioOfRatiosMad: processed.metric.ratioOfRatiosMad,
        redAcDcProxyPercent: processed.metric.redAcDcProxyPercent,
        irAcDcProxyPercent: processed.metric.irAcDcProxyPercent,
        spo2Percent: null,
        spo2Status: processed.metric.spo2Status,
        spo2QualityEligible: processed.metric.spo2QualityEligible === true,
        spo2GateChecks: processed.metric.spo2GateChecks || {},
        spo2GateDiagnostics: processed.metric.spo2GateDiagnostics || {},
        ratioValidBeats: processed.metric.ratioValidBeats || 0,
        ratioAcceptedBeats: processed.metric.ratioAcceptedBeats || 0,
        ratioChannelAgreement: processed.metric.ratioChannelAgreement,
        respiratoryRate: processed.metric.respiratoryRate,
        respiratoryStatus: processed.metric.respiratoryStatus,
        respiratoryMethods: processed.metric.respiratoryMethods || {},
        motionScore: null,
        motionState: 'PENDING',
        motionElapsedMs: null,
        motionAgeMs: null,
        motionTimeDeltaMs: null,
        accelDynamicRmsMg: null,
        gyroDynamicRmsDps: null,
        motionAssociationStatus: 'PENDING'
      };
      if (state.activeSession.imuAvailable && state.activeSession.ppgSyncReceived) {
        state.pendingPpgMetricAssociations.push({ elapsedMs: ppgElapsedMs, metric, queuedAtPerfMs: performance.now() });
        flushPendingPpgMotionAssociations(false);
      } else {
        applyMotionAssociation(ppgElapsedMs, metric, 'metric');
        state.activeSession.metrics.push(metric);
      }
      updateMetricUi({ ...processed.metric, contactStatus: contact.status, contactReason: contact.reason });
      scheduleLiveChart();
    }

    state.lastExpectedIndex = sample.sampleIndex + 1;
    state.activeSession.lastPpgSampleIndex = state.lastExpectedIndex;

    if (state.pendingSamples.length >= PERSIST_CHUNK_SIZE) {
      flushSamples();
    }
  }

  state.activeSession.packetCount = state.packetCount;
  state.activeSession.missingSamples = state.missingSamples;
  state.activeSession.duplicateSamples = state.duplicateSamples;

  const now = Date.now();
  if (now - state.lastMetricPersistAt > 5000) {
    state.lastMetricPersistAt = now;
    persistSessionMetadata();
  }
}

async function importDeviceArchiveRecord(record) {
  const deviceSessionId = Number(record.deviceSessionId);
  let session = state.activeSession?.deviceSessionId === deviceSessionId
    ? { ...state.activeSession }
    : await findSessionByDeviceSessionId(deviceSessionId);
  if (!session) {
    session = createRecoveredSession(
      record,
      state.archiveDeviceStatus?.recordingActive === true,
      state.archiveDeviceStatus?.imuAvailable !== false
    );
    session.deviceSessionId = deviceSessionId;
    session.id = await createSession(session);
  }

  const nextChunkNo = Math.max(0, Number(session.lastChunkNo) + 1 || 0);
  const imported = buildArchiveImport(record, session, nextChunkNo);
  const committed = await commitDeviceArchiveRecord(imported.session, imported.chunk);
  if (!committed.sessionId) throw new Error('The recovered data was saved without a valid session reference. The device block was not acknowledged.');

  if (!committed.duplicate && state.activeSession?.deviceSessionId === deviceSessionId) {
    state.activeSession = { ...imported.session, id: committed.sessionId };
    state.rawChunksSaved = Number(state.activeSession.rawChunksSaved) || state.rawChunksSaved;
  }
  return committed;
}

async function hydrateRecordingRuntime(session, deviceStatus) {
  state.activeSession = session;
  state.recording = true;
  state.sessionStartWallTime = Number(session.startedAt) || Date.now();
  state.ppgStreamOffsetMs = Number(deviceStatus?.ppgStreamOffsetMs ?? session.ppgStreamOffsetMs ?? 0);
  state.ppgSyncReceived = Boolean(state.ble?.ppgSyncAvailable || session.ppgSyncReceived);
  session.ppgStreamOffsetMs = state.ppgStreamOffsetMs;
  session.ppgSyncReceived = state.ppgSyncReceived;
  session.ppgImuAlignmentStatus = state.ppgSyncReceived
    ? 'firmware_shared_stream_clock_v1'
    : 'legacy_zero_offset_assumed';
  session.status = 'recording';
  session.endedAt = null;
  session.archiveSyncStatus = 'syncing';

  state.pendingPpgPacketsBeforeSync = [];
  state.pendingSamples = [];
  state.pendingImuSamples = [];
  state.pendingPpgMotionAssociations = [];
  state.pendingPpgMetricAssociations = [];
  state.latestImuElapsedMs = null;
  state.writeQueue = Promise.resolve();
  state.rawChunksSaved = Number(session.rawChunksSaved) || 0;
  state.rawChunksFailed = Number(session.rawChunksFailed) || 0;
  state.rawStorageWriteFailed = session.rawDataStorageStatus === 'not_saved' || session.rawDataStorageStatus === 'partial';
  state.processor.reset();
  state.contactMonitor.reset();
  state.motionProcessor.reset();
  state.lastMotionMetric = null;
  state.motionHistory = [];
  state.imuLastElapsedMs = null;
  state.imuMissingSamples = Number(session.imuMissingSamples) || 0;
  state.imuDuplicateSamples = Number(session.imuDuplicateSamples) || 0;
  state.imuInvalidSamples = Number(session.imuInvalidSamples) || 0;
  state.lastContactStatus = CONTACT_STATUS.WARMING_UP;
  state.contactEvents = [];
  state.activeContactEvent = null;
  state.lastExpectedIndex = Number.isFinite(Number(session.lastPpgSampleIndex))
    ? Number(session.lastPpgSampleIndex)
    : (Number.isFinite(Number(session.archiveMaxSampleIndex)) ? Number(session.archiveMaxSampleIndex) : null);
  state.missingSamples = Number(session.missingSamples) || 0;
  state.duplicateSamples = Number(session.duplicateSamples) || 0;
  state.invalidSampleRecords = Number(session.invalidSampleRecords) || 0;
  state.packetCount = Number(session.packetCount) || 0;
  state.lastMetricPersistAt = 0;

  if (Number.isFinite(Number(session.lastChunkNo))) {
    state.nextChunkNo = Number(session.lastChunkNo) + 1;
  } else {
    const chunks = await getSessionChunks(session.id);
    state.nextChunkNo = chunks.reduce((maximum, chunk) => Math.max(maximum, Number(chunk.chunkNo) || 0), -1) + 1;
  }
  await updateSession(session);
  setText('durationValue', formatDuration(Math.floor((Date.now() - state.sessionStartWallTime) / 1000)));
  updateMetricUi({ hr: null, quality: 'REACQUIRING', contactStatus: CONTACT_STATUS.WARMING_UP, respiratoryRate: null });
  updateContactUi({ status: CONTACT_STATUS.WARMING_UP, reason: 'Re-establishing optical contact after reconnect' });
  updateMotionUi(null, true);
  updateRecordingUi();
  if (durationTimer) window.clearInterval(durationTimer);
  durationTimer = window.setInterval(() => {
    if (!state.recording) return;
    setText('durationValue', formatDuration(Math.floor((Date.now() - state.sessionStartWallTime) / 1000)));
  }, 500);
}

async function drainQueuedLivePackets(deviceStatus) {
  const ppgPackets = state.pendingLivePackets.splice(0);
  const imuPackets = state.pendingLiveImuPackets.splice(0);
  state.archiveSyncInProgress = false;
  if (!state.recording || !state.activeSession) return;

  const firstQueuedIndex = ppgPackets
    .flatMap(packet => packet.samples || [])
    .reduce((minimum, sample) => Number.isFinite(sample.sampleIndex)
      ? Math.min(minimum, sample.sampleIndex) : minimum, Number.POSITIVE_INFINITY);
  const sessionBaseline = Math.max(
    Number(state.activeSession.lastPpgSampleIndex) || 0,
    Number(state.activeSession.archiveMaxSampleIndex) || 0
  );
  if (Number.isFinite(firstQueuedIndex)) {
    state.lastExpectedIndex = Math.min(sessionBaseline, firstQueuedIndex);
  } else if (sessionBaseline > 0) {
    state.lastExpectedIndex = sessionBaseline;
  } else if (Number.isFinite(deviceStatus?.ppgSampleIndex)) {
    state.lastExpectedIndex = deviceStatus.ppgSampleIndex;
  }

  for (const packet of imuPackets) processImuPacket(packet);
  for (const packet of ppgPackets) processPacket(packet);
  if (state.archiveQueueOverflow) {
    setText('recordingNote', 'Some live packets arrived while the archive was syncing and could not be queued. Check the recording completeness summary.');
    state.activeSession.signalEvents.push({
      type: 'live_queue_overflow_during_archive_sync',
      startTimeSeconds: state.ppgStreamOffsetMs / 1000,
      endTimeSeconds: state.ppgStreamOffsetMs / 1000,
      durationSeconds: 0,
      reason: 'The browser could not queue every live packet while the offline archive was synchronising.'
    });
    state.archiveQueueOverflow = false;
  }
}

async function connectDevice() {
  setError('');
  await state.writeQueue.catch(() => {});
  await pruneExpiredRawData().catch(error => console.warn('Raw sample retention cleanup failed:', error));

  if (!PulseFrameBle.isSupported()) {
    throw new Error('Web Bluetooth is not available here. Open the deployed HTTPS site in Chrome on Android.');
  }

  state.pendingLivePackets = [];
  state.pendingLiveImuPackets = [];
  state.archiveQueueOverflow = false;
  state.archiveDeviceStatus = null;
  state.ble = new PulseFrameBle({
    onSamples: processPacket,
    onImu: processImuPacket,
    onPpgSync: processPpgSync,
    onArchiveRecord: importDeviceArchiveRecord,
    onArchiveComplete: result => {
      state.lastArchiveSyncRecords = Number(result?.records) || 0;
      if (state.lastArchiveSyncRecords) {
        setText('recordingNote', `Recovered ${state.lastArchiveSyncRecords} offline data block(s) from your glasses.`);
      }
    },
    onDisconnect: () => {
      updateConnectionUi(false);
      if (state.recording) {
        flushPendingPpgMotionAssociations(true);
        flushSamples().then(() => persistSessionMetadata()).catch(error => console.warn('Could not save the disconnect boundary:', error));
        setText('recordingNote', 'Phone disconnected. Monitoring continues on the glasses; reconnect to recover saved data.');
      }
    },
    onStatus: message => setText('recordingNote', message)
  });

  const deviceName = await state.ble.connect();
  updateConnectionUi(true, deviceName);
  updateMotionUi(state.lastMotionMetric, true);

  let deviceStatus = null;
  try { deviceStatus = await state.ble.readArchiveStatus(); }
  catch (error) { console.warn('Could not read device archive status:', error); }
  state.archiveDeviceStatus = deviceStatus;

  if (deviceStatus?.recordingActive && Number(deviceStatus.deviceSessionId) > 0) {
    let session = await findSessionByDeviceSessionId(deviceStatus.deviceSessionId);
    if (!session && state.activeSession?.deviceSessionId === deviceStatus.deviceSessionId) session = state.activeSession;
    if (!session) {
      session = createRecoveredSession({
        deviceSessionId: deviceStatus.deviceSessionId,
        sessionStartedAt: deviceStatus.sessionStartedAt
      }, true, deviceStatus.imuAvailable);
      session.id = await createSession(session);
    } else if (!session.deviceSessionId) {
      session.deviceSessionId = deviceStatus.deviceSessionId;
    }
    await hydrateRecordingRuntime(session, deviceStatus);
  }

  let archiveSyncSucceeded = !state.ble.archiveControlCharacteristic;
  if (state.ble.archiveControlCharacteristic) {
    state.archiveSyncInProgress = true;
    updateRecordingUi();
    setText('recordingNote', 'Synchronising saved data from your glasses…');
    try {
      const result = await state.ble.syncOfflineArchive();
      archiveSyncSucceeded = true;
      state.lastArchiveSyncRecords = Number(result?.records) || 0;
    } catch (error) {
      state.archiveSyncInProgress = false;
      if (state.activeSession) {
        state.activeSession.archiveSyncStatus = 'pending_retry';
        await updateSession(state.activeSession).catch(() => {});
      }
      setText('recordingNote', /could not commit the latest offline block/i.test(error.message)
        ? 'The glasses could not save the latest offline block to flash. Earlier committed blocks remain available; the current partial block may be lost if the device loses power. Review recording completeness and check the device storage.'
        : 'Some saved data could not be transferred. Unacknowledged committed blocks remain on the glasses; reconnect and retry the sync.');
      setError(`Offline data synchronisation failed: ${error.message}`);
    }

    let afterStatus = deviceStatus;
    try { afterStatus = await state.ble.readArchiveStatus() || deviceStatus; }
    catch (error) { console.warn('Could not refresh device archive status:', error); }
    state.archiveDeviceStatus = afterStatus;
    if (afterStatus?.recordingActive && Number(afterStatus.deviceSessionId) > 0) {
      let session = await findSessionByDeviceSessionId(afterStatus.deviceSessionId);
      if (session) {
        if (!state.activeSession || state.activeSession.deviceSessionId !== afterStatus.deviceSessionId) {
          await hydrateRecordingRuntime(session, afterStatus);
        } else {
          state.activeSession = session;
          state.recording = true;
          state.sessionStartWallTime = Number(session.startedAt) || Date.now();
          state.ppgStreamOffsetMs = Number(afterStatus.ppgStreamOffsetMs) || 0;
          state.ppgSyncReceived = Boolean(state.ble.ppgSyncAvailable);
          state.nextChunkNo = Number(session.lastChunkNo) + 1 || state.nextChunkNo;
          state.rawChunksSaved = Number(session.rawChunksSaved) || state.rawChunksSaved;
          state.rawChunksFailed = Number(session.rawChunksFailed) || state.rawChunksFailed;
          state.lastExpectedIndex = Math.max(
            Number(session.lastPpgSampleIndex) || 0,
            Number(session.archiveMaxSampleIndex) || 0
          );
          if (!durationTimer) {
            durationTimer = window.setInterval(() => {
              if (state.recording) setText('durationValue', formatDuration(Math.floor((Date.now() - state.sessionStartWallTime) / 1000)));
            }, 500);
          }
        }
      }
    }
    await drainQueuedLivePackets(afterStatus);

    if (state.activeSession && !afterStatus?.recordingActive) {
      await finishRecording('interrupted', false);
    } else if (state.recording) {
      const warnings = [];
      if (afterStatus?.archiveWriteFailed) warnings.push('The glasses reported an offline-storage write failure');
      if (afterStatus?.overflowCount) warnings.push(`${afterStatus.overflowCount} archive block(s) were lost or overwritten`);
      if (afterStatus?.previousSessionInterrupted) warnings.push('The glasses restarted during an earlier capture; the unsaved final RAM block may be missing');
      if (!archiveSyncSucceeded) warnings.push('Offline transfer is incomplete; reconnect to retry');
      setText('recordingNote', warnings.length
        ? `${warnings.join('. ')}. Review the recording completeness before relying on its trends.`
        : (state.lastArchiveSyncRecords
          ? `Recovered ${state.lastArchiveSyncRecords} block(s). Monitoring has resumed.`
          : 'Monitoring has resumed on your glasses.'));
      await updateSession(state.activeSession);
    } else {
      // A page reload or ESP32 reboot can leave a persisted session marked as
      // recording even though the device is no longer capturing. Close it as
      // interrupted after transferring the durable archive.
      const orphanedSession = afterStatus?.deviceSessionId
        ? await findSessionByDeviceSessionId(afterStatus.deviceSessionId)
        : null;
      if (orphanedSession && orphanedSession.status === 'recording' && !afterStatus?.recordingActive) {
        orphanedSession.status = 'interrupted';
        orphanedSession.endedAt = Math.max(
          Date.now(),
          Number(orphanedSession.startedAt) + (Number(orphanedSession.archiveMaxElapsedMs) || 0)
        );
        orphanedSession.durationSeconds = Math.max(0, (orphanedSession.endedAt - orphanedSession.startedAt) / 1000);
        orphanedSession.archiveSyncStatus = archiveSyncSucceeded ? 'complete' : 'pending_retry';
        await updateSession(orphanedSession);
      }
      const warnings = [];
      if (afterStatus?.archiveWriteFailed) warnings.push('The glasses reported an offline-storage write failure');
      if (afterStatus?.overflowCount) warnings.push(`${afterStatus.overflowCount} archive block(s) were lost or overwritten`);
      if (afterStatus?.previousSessionInterrupted) warnings.push('The glasses restarted during capture; up to one partial 10-second block may not have reached flash');
      if (!archiveSyncSucceeded) warnings.push('Some saved data remains on the glasses and needs another sync');
      if (state.lastArchiveSyncRecords) warnings.push(`Recovered ${state.lastArchiveSyncRecords} archived block(s)`);
      setText('recordingNote', warnings.length ? `${warnings.join('. ')}.` : 'Device connected. Saved data has been synchronised.');
    }
  } else if (state.recording) {
    setText('recordingNote', 'This firmware does not support offline recovery. Data captured while the phone was disconnected may be missing.');
  }

  updateRecordingUi();
  updateMotionUi(state.lastMotionMetric, true);
  await renderHistory();
  await renderAnalytics();
}

async function disconnectDevice() {
  await state.ble?.disconnect();
  updateConnectionUi(false);
  if (state.recording) {
    setText('recordingNote', 'Phone disconnected. Monitoring continues on the glasses; reconnect to recover saved data.');
  }
}

async function startRecording() {
  if (!state.connected || !state.ble) throw new Error('Connect to PulseFrame first.');
  if (state.recording) return;

  const session = {
    startedAt: Date.now(),
    endedAt: null,
    durationSeconds: 0,
    location: 'eyewear_fixed',
    sensorPosition: 'fixed_eyewear_mount',
    activityCondition: 'not_user_specified',
    protocol: 'not_specified',
    notes: '',
    sampleRate: SAMPLE_RATE,
    imuSampleRate: 25,
    imuAvailable: state.ble.imuAvailable === true,
    ppgSyncAvailable: state.ble.ppgSyncAvailable === true,
    ppgStreamOffsetMs: null,
    ppgSyncReceived: false,
    ppgSyncSource: null,
    ppgImuAlignmentStatus: state.ble.ppgSyncAvailable ? 'awaiting_firmware_sync' : 'legacy_zero_offset_assumed',
    motionCalibration: null,
    status: 'recording',
    rawDataStorageStatus: 'recording',
    rawChunksSaved: 0,
    rawChunksFailed: 0,
    sampleCount: 0,
    missingSamples: 0,
    duplicateSamples: 0,
    invalidSampleRecords: 0,
    packetCount: 0,
    imuSampleCount: 0,
    alignedPpgSamples: 0,
    unalignedPpgSamples: 0,
    motionAssociationAgeSumMs: 0,
    motionAssociationAgeCount: 0,
    motionAssociationAgeMaxMs: 0,
    imuMissingSamples: 0,
    imuDuplicateSamples: 0,
    imuInvalidSamples: 0,
    motionScoreSum: 0,
    motionMetricCount: 0,
    movingImuSamples: 0,
    accelDynamicRmsSum: 0,
    accelDynamicRmsCount: 0,
    gyroDynamicRmsSum: 0,
    gyroDynamicRmsCount: 0,
    motionStateCounts: {},
    contactLostSamples: 0,
    redWeakSamples: 0,
    irWeakSamples: 0,
    hrInvalidSamples: 0,
    spo2InvalidSamples: 0,
    signalEvents: [],
    metrics: [],
    firmware: 'PulseFrame ESP32-C3 BLE firmware v4.2.2 (confirmed Stop + PPG/IMU + tiered offline archive v1)',
    processing: 'PulseFrame PPG pipeline with optical quality gating, exploratory respiratory estimation, session-adaptive motion calibration and coarse shared-clock PPG/IMU association',
    appVersion: APP_VERSION
  };

  state.activeSession = session;
  state.activeSession.id = await createSession(session);
  state.sessionStartWallTime = Date.now();
  state.ppgStreamOffsetMs = null;
  state.ppgSyncReceived = false;
  state.pendingPpgPacketsBeforeSync = [];
  if (!state.ble.ppgSyncAvailable) {
    state.ppgStreamOffsetMs = 0;
    state.ppgSyncReceived = true;
    state.activeSession.ppgStreamOffsetMs = 0;
    state.activeSession.ppgImuAlignmentStatus = 'legacy_zero_offset_assumed';
  }
  state.pendingSamples = [];
  state.pendingImuSamples = [];
  state.pendingPpgMotionAssociations = [];
  state.pendingPpgMetricAssociations = [];
  state.latestImuElapsedMs = null;
  state.nextChunkNo = 0;
  state.writeQueue = Promise.resolve();
  state.rawChunksSaved = 0;
  state.rawChunksFailed = 0;
  state.rawStorageWriteFailed = false;
  state.processor.reset();
  state.contactMonitor.reset();
  state.motionProcessor.reset();
  // Keep the stream-sync fallback chosen above. New firmware waits for the
  // explicit sync notification; older firmware uses a clearly labelled zero offset.
  state.lastMotionMetric = null;
  state.motionHistory = [];
  state.imuLastElapsedMs = null;
  state.imuMissingSamples = 0;
  state.imuDuplicateSamples = 0;
  state.imuInvalidSamples = 0;
  state.lastContactStatus = CONTACT_STATUS.WARMING_UP;
  state.contactEvents = [];
  state.activeContactEvent = null;
  state.lastExpectedIndex = null;
  state.missingSamples = 0;
  state.duplicateSamples = 0;
  state.invalidSampleRecords = 0;
  state.packetCount = 0;
  state.lastMetricPersistAt = 0;
  updateMetricUi({ hr: null, qualityScore: null, quality: 'WARMING UP', consensusStatus: 'warming_up', acDcProxyPercent: null, ratioOfRatios: null, respiratoryRate: null, respiratoryStatus: 'waiting_for_30s_of_data' });
  updateMotionUi(null, true);
  updateContactUi({ status: CONTACT_STATUS.WARMING_UP, validForHr: false, validForSpo2: false, reason: 'Establishing initial optical baseline' });
  setText('durationValue', '00:00');
  setText('recordingNote', 'Monitoring is active. Keep the glasses comfortably in place; movement and signal quality are assessed automatically.');

  try {
    state.recording = true;
    updateRecordingUi();
    const streamClockSynced = await state.ble.startStream(session.startedAt);
    try {
      const deviceStatus = await state.ble.readArchiveStatus();
      if (deviceStatus && Number(deviceStatus.deviceSessionId) > 0) {
        session.deviceSessionId = Number(deviceStatus.deviceSessionId);
        session.startedAt = Number(deviceStatus.sessionStartedAt) || session.startedAt;
        session.lastPpgSampleIndex = Number(deviceStatus.ppgSampleIndex) || 0;
        session.deviceCaptureVersion = 'PulseFrame firmware v4.2.2; confirmed Stop; tiered offline archive v1';
        state.sessionStartWallTime = session.startedAt;
        await updateSession(session);
      }
    } catch (statusError) {
      console.warn('Could not attach the firmware session identifier:', statusError);
    }
    if (state.ble.ppgSyncAvailable && !streamClockSynced) {
      setText('recordingNote', 'PPG/IMU sync timestamp was not received. Raw recordings will be retained with a zero-offset fallback, but motion/PPG alignment will be marked unavailable.');
    }
    durationTimer = window.setInterval(() => {
      if (!state.recording) return;
      const seconds = Math.floor((Date.now() - state.sessionStartWallTime) / 1000);
      setText('durationValue', formatDuration(seconds));
    }, 500);
  } catch (error) {
    state.recording = false;
    updateRecordingUi();
    state.activeSession.status = 'failed_to_start';
    state.activeSession.endedAt = Date.now();
    state.activeSession.rawDataStorageStatus = 'no_samples';
    state.activeSession.rawSampleDataAvailable = false;
    await updateSession(state.activeSession);
    state.activeSession = null;
    throw error;
  }
}

async function finishRecording(status = 'completed', sendStop = true) {
  if (!state.activeSession) return;
  let stopStatus = null;
  if (sendStop) {
    if (!state.ble || !state.connected) {
      throw new Error('The glasses are not connected. Reconnect before stopping so the device can confirm that recording has ended.');
    }
    if (state.stopInProgress) return;
    state.stopInProgress = true;
    updateRecordingUi();
    setText('recordingNote', 'Sending Stop to the glasses and waiting for device confirmation…');
    try {
      stopStatus = await state.ble.stopStream();
      state.archiveDeviceStatus = stopStatus;
      state.activeSession.deviceStopConfirmed = true;
      state.activeSession.deviceStopConfirmedAt = Date.now();
      state.activeSession.deviceArchiveWriteFailed = Boolean(stopStatus.archiveWriteFailed);
    } catch (error) {
      state.stopInProgress = false;
      updateRecordingUi();
      setText('recordingNote', 'Stop has not been confirmed by the glasses. Monitoring remains open; keep the connection active and retry Stop.');
      throw error;
    }
    // Give the final PPG/IMU notification callbacks a moment to drain after
    // the firmware has confirmed that both capture flags are clear.
    await new Promise(resolve => setTimeout(resolve, 250));
  }

  let archiveSyncFailed = false;
  if (state.connected && state.ble?.archiveControlCharacteristic) {
    state.archiveSyncInProgress = true;
    state.stopInProgress = false;
    updateRecordingUi();
    try {
      const result = await state.ble.syncOfflineArchive();
      state.lastArchiveSyncRecords = Number(result?.records) || state.lastArchiveSyncRecords;
      state.activeSession.archiveSyncStatus = 'complete';
    } catch (error) {
      archiveSyncFailed = true;
      state.activeSession.archiveSyncStatus = 'pending_retry';
      console.warn('Final offline archive sync failed:', error);
    } finally {
      let statusSnapshot = null;
      try { statusSnapshot = await state.ble.readArchiveStatus(); } catch { /* status is supplementary */ }
      state.archiveDeviceStatus = statusSnapshot || state.archiveDeviceStatus;
      await drainQueuedLivePackets(statusSnapshot || state.archiveDeviceStatus);
    }
  } else if (sendStop) {
    state.stopInProgress = false;
    updateRecordingUi();
  }

  if (state.ble?.ppgSyncAvailable && !state.ppgSyncReceived) {
    // Preserve recordings from a failed sync notification with an explicit
    // zero-offset fallback. Such sessions are not considered fully aligned.
    if (state.ppgStreamOffsetMs === null) state.ppgStreamOffsetMs = 0;
    state.activeSession.ppgStreamOffsetMs = state.ppgStreamOffsetMs;
    state.activeSession.ppgImuAlignmentStatus = 'sync_missing_fallback_zero';
    state.activeSession.ppgSyncReceived = false;
    state.ppgSyncReceived = true;
  }
  if (state.pendingPpgPacketsBeforeSync.length) {
    const pending = state.pendingPpgPacketsBeforeSync.splice(0);
    for (const packet of pending) processPacket(packet);
  }
  // Resolve the final PPG samples against all IMU notifications received in
  // this session. The tail may have no future IMU bracket, so force nearest-
  // available association and mark samples outside tolerance as unmatched.
  flushPendingPpgMotionAssociations(true);
  state.recording = false;
  state.stopInProgress = false;
  if (durationTimer) window.clearInterval(durationTimer);
  durationTimer = null;
  updateRecordingUi();

  await flushSamples();
  await state.writeQueue;

  const session = state.activeSession;
  session.rawChunksSaved = Math.max(Number(session.rawChunksSaved) || 0, state.rawChunksSaved);
  session.rawChunksFailed = Math.max(Number(session.rawChunksFailed) || 0, state.rawChunksFailed);
  session.rawDataStorageStatus = state.rawChunksFailed > 0
    ? classifyRawStorageStatus(session.rawChunksSaved, session.rawChunksFailed)
    : (session.rawChunksSaved > 0 || Number(session.archiveRecordCount) > 0 ? 'saved' : 'no_samples');
  const deviceArchiveWriteFailed = Boolean(
    stopStatus?.archiveWriteFailed || state.archiveDeviceStatus?.archiveWriteFailed
  );
  if (deviceArchiveWriteFailed) {
    session.deviceArchiveWriteFailed = true;
    session.rawDataStorageStatus = session.rawChunksSaved > 0 || (session.archiveCoverage || []).length > 0
      ? 'partial'
      : 'not_saved';
    session.rawDataLossReason = 'The glasses reported that an offline archive block could not be committed to flash.';
  }
  if (sendStop) {
    session.deviceStopConfirmed = true;
    session.deviceStopConfirmedAt = session.deviceStopConfirmedAt || Date.now();
  } else if (state.archiveDeviceStatus && !state.archiveDeviceStatus.recordingActive && !state.archiveDeviceStatus.archiveCaptureActive) {
    session.deviceStopConfirmed = true;
    session.deviceStopConfirmedAt = session.deviceStopConfirmedAt || Date.now();
  }
  session.rawSampleDataAvailable = session.rawChunksSaved > 0 || (session.archiveCoverage || []).length > 0;
  const lastSampleIndex = state.lastExpectedIndex === null ? null : state.lastExpectedIndex - 1;
  if (state.activeContactEvent) closeActiveContactEvent(lastSampleIndex);
  session.endedAt = Date.now();
  session.durationSeconds = Math.max(0, (session.endedAt - session.startedAt) / 1000);
  session.status = archiveSyncFailed && status === 'completed' ? 'completed_pending_archive_sync' : status;
  if (archiveSyncFailed) session.archiveSyncStatus = 'pending_retry';
  session.missingSamples = state.missingSamples;
  session.duplicateSamples = state.duplicateSamples;
  session.invalidSampleRecords = state.invalidSampleRecords;
  session.packetCount = state.packetCount;
  session.imuMissingSamples = state.imuMissingSamples;
  session.imuDuplicateSamples = state.imuDuplicateSamples;
  session.imuInvalidSamples = state.imuInvalidSamples;
  session.motionSummary = {
    sampleCount: session.imuSampleCount || 0,
    missingSamples: state.imuMissingSamples,
    duplicateSamples: state.imuDuplicateSamples,
    invalidSamples: state.imuInvalidSamples,
    meanMotionScore: session.motionMetricCount ? session.motionScoreSum / session.motionMetricCount : null,
    meanAccelDynamicRmsMg: session.accelDynamicRmsCount ? session.accelDynamicRmsSum / session.accelDynamicRmsCount : null,
    meanGyroDynamicRmsDps: session.gyroDynamicRmsCount ? session.gyroDynamicRmsSum / session.gyroDynamicRmsCount : null,
    movingWindowPercent: session.motionMetricCount ? 100 * session.movingImuSamples / session.motionMetricCount : null,
    stateCounts: session.motionStateCounts || {},
    baselineCalibration: session.motionCalibration || null,
    ppgStreamOffsetMs: session.ppgStreamOffsetMs,
    ppgImuAlignmentStatus: session.ppgImuAlignmentStatus,
    alignedPpgSamples: session.alignedPpgSamples || 0,
    unalignedPpgSamples: session.unalignedPpgSamples || 0,
    alignmentCoveragePercent: session.imuAvailable && session.ppgSyncReceived && session.sampleCount ? 100 * (session.alignedPpgSamples || 0) / session.sampleCount : null,
    meanPpgImuAssociationAgeMs: session.motionAssociationAgeCount ? session.motionAssociationAgeSumMs / session.motionAssociationAgeCount : null,
    maxPpgImuAssociationAgeMs: session.motionAssociationAgeMaxMs ?? null,
    associationToleranceMs: MAX_PPG_IMU_ASSOCIATION_MS,
    futureBracketWaitMs: IMU_FUTURE_WAIT_MS,
    sampleRateHz: 25,
    classifier: 'M3.0.4 session-adaptive 5-MAD motion classifier with Phase-3 resting fallback'
  };
  session.summary = summarizeSession(
    session.metrics,
    session.sampleCount,
    session.missingSamples,
    session.duplicateSamples,
    session.signalEvents || [],
    session
  );
  session.sampleIntegrityPercent = session.summary.sampleIntegrityPercent;
  await updateSession(session);

  state.activeSession = null;
  state.motionProcessor.reset();
  state.lastMotionMetric = null;
  state.motionHistory = [];
  updateMotionUi(null, state.connected);
  const completionNotes = [];
  if (archiveSyncFailed) completionNotes.push('Monitoring stopped, but some glasses-side data still needs to sync. Reconnect PulseFrame and retry before clearing the device archive.');
  if (deviceArchiveWriteFailed) completionNotes.push('The glasses reported an offline flash-write failure; this session may be incomplete.');
  if (!completionNotes.length) completionNotes.push(status === 'completed' ? 'Session saved on this phone. The glasses confirmed that recording stopped.' : 'Session ended early. The device is no longer recording; data received so far was saved.');
  setText('recordingNote', completionNotes.join(' '));
  setText('streamStatus', state.connected ? 'Connected · idle' : 'Device disconnected');
  await pruneExpiredRawData().catch(error => console.warn('Raw sample retention cleanup failed:', error));
  await renderHistory();
  await renderAnalytics();
}


function formatDuration(totalSeconds) {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const mm = String(Math.floor(seconds / 60)).padStart(2, '0');
  const ss = String(seconds % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

function showTab(tabId) {
  document.querySelectorAll('.tab-button').forEach(button => {
    button.classList.toggle('active', button.dataset.tab === tabId);
  });
  document.querySelectorAll('.tab-content').forEach(section => {
    section.classList.toggle('active', section.id === tabId);
  });
  if (tabId === 'historyTab') renderHistory();
  if (tabId === 'analyticsTab') renderAnalytics();
  if (tabId === 'liveTab') scheduleLiveChart();
}

async function renderHistory() {
  const list = $('historyList');
  const sessions = await getAllSessions();
  list.innerHTML = '';
  $('historyEmpty').hidden = sessions.length > 0;
  if (state.currentDetailId !== null) return;

  for (const session of sessions) {
    const button = document.createElement('button');
    button.className = 'history-card';
    button.dataset.sessionId = String(session.id);
    const left = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = 'Monitoring session';
    const date = document.createElement('small');
    date.textContent = `${new Date(session.startedAt).toLocaleString()} · ${formatDuration(session.durationSeconds || 0)}`;
    left.append(title, date);
    const right = document.createElement('div');
    right.className = 'history-right';
    const summary = summarizeSession(session.metrics || [], session.sampleCount || 0, session.missingSamples || 0, session.duplicateSamples || 0, session.signalEvents || [], session);
    const avg = Number.isFinite(summary.medianHrBpm) ? Math.round(summary.medianHrBpm) : null;
    const value = document.createElement('strong');
    value.textContent = avg === null ? '-- BPM' : `${avg} BPM`;
    const meta = document.createElement('small');
    const coverageText = Number.isFinite(summary.reportableHrWindowPercent) ? `${summary.reportableHrWindowPercent.toFixed(0)}% pulse coverage` : 'Pulse coverage unavailable';
    const rawText = session.rawDataPrunedAt ? ' · detailed samples expired'
      : session.rawDataStorageStatus === 'partial' ? ' · raw data partially saved'
      : session.rawDataStorageStatus === 'not_saved' ? ' · raw data not saved' : '';
    const deviceWarning = session.deviceArchiveWriteFailed ? ' · glasses flash-write failure' : '';
    meta.textContent = `${coverageText}${rawText}${deviceWarning}`;
    right.append(value, meta);
    button.append(left, right);
    button.addEventListener('click', () => openSessionDetail(session.id));
    list.append(button);
  }
}

function hrsMean(items) {
  if (!items.length) return null;
  return Math.round(items.reduce((sum, item) => sum + item.hr, 0) / items.length);
}

function medianValue(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}


async function openSessionDetail(sessionId) {
  const session = await getSession(sessionId);
  if (!session) return;
  state.currentDetailId = Number(sessionId);
  $('historyList').hidden = true;
  $('historyEmpty').hidden = true;
  $('sessionDetail').hidden = false;
  setText('detailTitle', 'Monitoring session');
  setText('detailSubtitle', `${new Date(session.startedAt).toLocaleString()} · ${formatDuration(session.durationSeconds || 0)} · ${session.status || 'saved'}`);

  const summary = summarizeSession(
    session.metrics || [], session.sampleCount || 0,
    session.missingSamples || 0, session.duplicateSamples || 0, session.signalEvents || [], session
  );
  const rawStatus = session.rawDataPrunedAt
    ? 'Original sensor samples have expired. This session summary and its derived trends are preserved.'
    : session.rawDataStorageStatus === 'partial'
      ? 'Only part of the original sensor data was saved because browser storage failed. Treat this recording as incomplete.'
      : session.rawDataStorageStatus === 'not_saved'
        ? 'Original sensor samples could not be saved. Only the session information and any derived metrics remain.'
        : session.rawDataStorageStatus === 'no_samples'
          ? 'No sensor samples were received in this session.'
          : 'Original sensor samples are available in this browser until the selected retention period ends.';
  const compactedNote = (session.dailyAggregates?.length || session.dailySignalAggregates?.length)
    ? ' Older history is represented by daily aggregates, not individual sensor samples.' : '';
  const deviceWriteWarning = session.deviceArchiveWriteFailed
    ? ' The glasses reported an offline flash-write failure, so some device-side samples may be missing.' : '';
  const stopConfirmationNote = session.deviceStopConfirmed
    ? ' The glasses confirmed that capture had stopped.' : '';
  $('detailContext').textContent = rawStatus + compactedNote + deviceWriteWarning + stopConfirmationNote;

  const movement = session.motionSummary?.stateCounts || {};
  const dominantMovement = Object.entries(movement).sort((a, b) => b[1] - a[1])[0]?.[0];
  const details = [
    ['Median pulse', Number.isFinite(summary.medianHrBpm) ? `${Math.round(summary.medianHrBpm)} BPM` : 'Not available'],
    ['Pulse range', Number.isFinite(summary.minimumHrBpm) ? `${Math.round(summary.minimumHrBpm)}–${Math.round(summary.maximumHrBpm)} BPM` : 'Not available'],
    ['Pulse coverage', Number.isFinite(summary.reportableHrWindowPercent) ? `${summary.reportableHrWindowPercent.toFixed(1)}%` : 'Not available'],
    ['Breathing estimate', Number.isFinite(summary.medianRespiratoryCandidateBpm) ? `${summary.medianRespiratoryCandidateBpm.toFixed(1)} /min` : 'Not enough usable data'],
    ['Movement', dominantMovement ? friendlyMotionState(dominantMovement) : 'Not available'],
    ['Recording completeness', Number.isFinite(summary.sampleIntegrityPercent) ? `${summary.sampleIntegrityPercent.toFixed(1)}%` : 'Not available'],
    ['Contact interruptions', String(summary.contactLossEvents || 0)],
    ['Recorded duration', formatDuration(session.durationSeconds || 0)]
  ];
  $('detailMetrics').innerHTML = '';
  for (const [label, value] of details) {
    const chip = document.createElement('div');
    chip.className = 'detail-chip';
    chip.textContent = label;
    const strong = document.createElement('strong');
    strong.textContent = value;
    chip.append(strong);
    $('detailMetrics').append(chip);
  }

  const eventList = $('detailEvents');
  eventList.innerHTML = '';
  const contactEvents = (session.signalEvents || []).filter(event => event.type === 'contact_lost');
  if (!contactEvents.length) {
    const empty = document.createElement('p');
    empty.className = 'inline-note';
    empty.textContent = 'No sustained sensor-contact interruptions were recorded.';
    eventList.append(empty);
  } else {
    const note = document.createElement('p');
    note.className = 'inline-note';
    note.textContent = `${contactEvents.length} sensor-contact interruption${contactEvents.length === 1 ? '' : 's'} detected during this session.`;
    eventList.append(note);
  }

  const hrPoints = [
    ...(session.dailyAggregates || []).filter(row => Number.isFinite(row.meanHr)).map(row => ({ time: Date.parse(`${row.day}T12:00:00Z`), hr: row.meanHr })),
    ...(session.metrics || []).filter(metric => Number.isFinite(metric.hr) && metric.quality !== 'POOR')
      .map(metric => ({ time: Number(session.startedAt) + Number(metric.elapsedSeconds || 0) * 1000, hr: metric.hr }))
  ].sort((a, b) => a.time - b.time);
  drawTrend($('detailHrChart'), hrPoints.slice(-180));
  $('exportMetadataButton').onclick = () => exportSessionMetadata(session);
  $('deleteSessionButton').onclick = async () => {
    if (!confirm('Delete this session, its summary and any remaining raw samples from this phone?')) return;
    await deleteSession(sessionId);
    closeSessionDetail();
    await renderHistory();
    await renderAnalytics();
  };
}


function closeSessionDetail() {
  state.currentDetailId = null;
  $('sessionDetail').hidden = true;
  $('historyList').hidden = false;
  renderHistory();
}

function exportSessionMetadata(session) {
  const payload = {
    exportedAt: new Date().toISOString(),
    session,
    note: 'Contains session metadata and derived metrics. Raw samples, when retained, are included in the full PulseFrame backup.'
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: 'application/json;charset=utf-8'
  });
  downloadBlob(blob, `pulseframe_session_${session.id}_metadata.json`);
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}


async function renderAnalytics() {
  const sessions = await getAllSessions();
  const allMetrics = sessions.flatMap(session => session.metrics || []);
  const qualified = allMetrics.filter(metric => Number.isFinite(metric.hr) && metric.quality !== 'POOR');
  const dailyRows = sessions.flatMap(session => session.dailyAggregates || []);
  const dailyHrRows = dailyRows.filter(row => Number.isFinite(row.meanHr) && Number(row.hrCount) > 0);
  const recentHrSum = qualified.reduce((sum, metric) => sum + metric.hr, 0);
  const historicHrSum = dailyHrRows.reduce((sum, row) => sum + Number(row.meanHr) * Number(row.hrCount), 0);
  const historicHrCount = dailyHrRows.reduce((sum, row) => sum + Number(row.hrCount), 0);
  const average = (qualified.length + historicHrCount) > 0
    ? Math.round((recentHrSum + historicHrSum) / (qualified.length + historicHrCount)) : null;
  const stillPulseValues = allMetrics
    .filter(metric => Number.isFinite(metric.hr) && metric.quality !== 'POOR' &&
      metric.motionState === 'STATIONARY' && metric.motionAssociationStatus === 'MATCHED')
    .map(metric => metric.hr);
  const stillPulseMedian = stillPulseValues.length >= 3 ? medianValue(stillPulseValues) : null;
  const rrValues = allMetrics.filter(metric => Number.isFinite(metric.respiratoryRate) &&
    metric.quality !== 'POOR' && metric.respiratoryStatus === 'exploratory_consensus_candidate_not_validated')
    .map(metric => metric.respiratoryRate);
  const summaries = sessions.map(session => summarizeSession(
    session.metrics || [], session.sampleCount || 0, session.missingSamples || 0,
    session.duplicateSamples || 0, session.signalEvents || [], session
  ));
  const coverage = summaries.map(summary => summary.reportableHrWindowPercent).filter(Number.isFinite);
  const dailyMetricCount = dailyRows.reduce((sum, row) => sum + Math.max(0, Number(row.metricCount) || 0), 0);
  const dailyQualifiedCount = dailyRows.reduce((sum, row) => sum + Math.max(0, Number(row.qualifiedHrCount ?? row.hrCount) || 0), 0);
  const recentMetricCount = allMetrics.length;
  const recentQualifiedCount = qualified.length;
  const totalExpected = sessions.reduce((sum, session) => sum + Math.max(0, Number(session.sampleCount) || 0) + Math.max(0, Number(session.missingSamples) || 0), 0);
  const totalReceived = sessions.reduce((sum, session) => sum + Math.max(0, Number(session.sampleCount) || 0), 0);

  setText('analyticsSessions', String(sessions.length));
  setText('analyticsHr', average === null ? '--' : String(average));
  setText('analyticsStillPulse', stillPulseMedian === null ? '--' : String(Math.round(stillPulseMedian)));
  const medianResp = medianValue(rrValues);
  setText('analyticsResp', medianResp === null ? '--' : medianResp.toFixed(1));
  const totalMetricWindows = recentMetricCount + dailyMetricCount;
  const totalQualifiedWindows = recentQualifiedCount + dailyQualifiedCount;
  setText('analyticsCoverage', totalMetricWindows > 0
    ? (100 * totalQualifiedWindows / totalMetricWindows).toFixed(1)
    : (coverage.length ? (coverage.reduce((a, b) => a + b, 0) / coverage.length).toFixed(1) : '--'));
  setText('analyticsIntegrity', totalExpected > 0 ? (100 * totalReceived / totalExpected).toFixed(1) : '--');

  const points = [];
  for (const session of sessions) {
    for (const metric of (session.metrics || [])) {
      if (Number.isFinite(metric.hr) && metric.quality !== 'POOR') {
        points.push({ time: Number(session.startedAt) + Number(metric.elapsedSeconds || 0) * 1000, hr: metric.hr });
      }
    }
    for (const row of (session.dailyAggregates || [])) {
      if (Number.isFinite(row.meanHr)) points.push({ time: Date.parse(`${row.day}T12:00:00Z`), hr: row.meanHr, aggregated: true });
    }
  }
  points.sort((a, b) => a.time - b.time);
  drawTrend($('analyticsChart'), points.slice(-180));

  const movement = summarizeMovement(sessions);
  const container = $('analyticsMovement');
  if (container) {
    container.innerHTML = '';
    if (!movement.length) {
      container.textContent = 'Movement estimates will appear after sessions with motion data are saved.';
    } else {
      for (const item of movement.slice(0, 5)) {
        const row = document.createElement('div');
        row.className = 'movement-row';
        const label = document.createElement('span');
        label.textContent = friendlyMotionState(item.state);
        const value = document.createElement('strong');
        value.textContent = `${item.percent.toFixed(0)}%`;
        row.append(label, value);
        container.append(row);
      }
    }
  }
  await updateStorageUi();
}

async function updateStorageUi() {
  const estimate = await getStorageEstimate();
  if (estimate && Number.isFinite(estimate.usage)) {
    const quota = Number.isFinite(estimate.quota) ? estimate.quota : null;
    setText('storageEstimate', quota
      ? `${(estimate.usage / (1024 * 1024)).toFixed(1)} MB of ${(quota / (1024 * 1024)).toFixed(0)} MB`
      : `${(estimate.usage / (1024 * 1024)).toFixed(1)} MB used`);
  } else {
    setText('storageEstimate', 'Unavailable in this browser');
  }
  let persisted = false;
  try { persisted = await navigator.storage?.persisted?.(); } catch { /* unsupported */ }
  setText('storagePersistence', persisted ? 'Protected from routine eviction' : 'Best-effort browser storage');
  const days = currentRawRetentionDays();
  setText('retentionStatus', `Full-resolution samples: ${days} days. Compact 25 Hz waveform: up to 30 days. Detailed analysis points: 90 days, then daily averages are retained.`);
  const archiveStatus = state.archiveDeviceStatus;
  setText('deviceArchiveStatus', archiveStatus?.archiveWriteFailed
    ? 'Glasses storage reported a write problem. Reconnect and review recording completeness.'
    : archiveStatus?.overflowCount
      ? `The glasses report ${archiveStatus.overflowCount} archived block(s) lost or overwritten.`
      : archiveStatus?.previousSessionInterrupted
        ? 'The glasses restarted during capture. A final partial block may be missing.'
        : 'When disconnected, the glasses retain recent waveforms and progressively compact older data. Reconnect to synchronise it.');
}

function currentRawRetentionDays() {
  return normalizeRetentionDays(localStorage.getItem(RAW_RETENTION_KEY), 7);
}

async function chunkAbsoluteTimeMs(session, chunk) {
  const archiveElapsed = Number(chunk.archiveElapsedStartMs);
  if (Number.isFinite(archiveElapsed)) return Number(session.startedAt) + archiveElapsed;
  const sampleElapsed = Number(chunk.samples?.[0]?.timeSeconds);
  if (Number.isFinite(sampleElapsed)) return Number(session.startedAt) + sampleElapsed * 1000;
  const imuElapsed = Number(chunk.imuSamples?.[0]?.elapsedMs);
  if (Number.isFinite(imuElapsed)) return Number(session.startedAt) + imuElapsed;
  return Number(chunk.savedAt) || Number(session.startedAt);
}

async function pruneExpiredRawData(days = currentRawRetentionDays()) {
  await state.writeQueue.catch(() => {});
  const now = Date.now();
  const rawCutoff = now - days * 24 * 60 * 60 * 1000;
  const mediumCutoff = now - 30 * 24 * 60 * 60 * 1000;
  const detailMetricCutoff = now - 90 * 24 * 60 * 60 * 1000;
  const summaryCutoff = now - 365 * 24 * 60 * 60 * 1000;
  const storedSessions = await getAllSessions();
  let prunedChunks = 0;

  for (const storedSession of storedSessions) {
    // For an active session use the in-memory metrics and latest counters rather
    // than overwriting them with a stale IndexedDB snapshot.
    const isActive = state.activeSession?.id === storedSession.id && state.recording;
    const session = isActive ? state.activeSession : storedSession;
    const chunks = await getSessionChunks(session.id);
    const remove = [];
    let sawWaveform = false;

    for (const chunk of chunks) {
      const hasWaveform = (chunk.samples?.length || 0) > 0 || (chunk.imuSamples?.length || 0) > 0;
      const tier = String(chunk.archiveTier || '').toLowerCase();
      const resolution = String(chunk.resolution || '').toLowerCase();
      const when = await chunkAbsoluteTimeMs(session, chunk);
      const isRaw = ['raw', 'live_raw'].includes(resolution) || (!resolution && hasWaveform) || tier === 'raw';
      const isMedium = resolution === 'medium' || tier === 'medium';
      if (hasWaveform) sawWaveform = true;

      if ((isRaw && when < rawCutoff) || (isMedium && when < mediumCutoff)) {
        remove.push(chunk);
        continue;
      }

      const aggregation = String(chunk.archiveSummary?.aggregation || tier).toLowerCase();
      const isCompactSummary = Boolean(chunk.archiveSummary) && ['minute', 'hourly', 'daily'].includes(aggregation);
      if (isCompactSummary && when < summaryCutoff) {
        const day = new Date(when).toISOString().slice(0, 10);
        if (chunk.archiveSummaryEligibleForDailyRollup !== false) {
          // Legacy v4.1 chunks have no eligibility flag and are retained using
          // their prior best-effort semantics. v4.2 explicitly excludes any
          // summary whose represented PPG interval overlapped another tier.
          addDailySignalSummary(session, chunk.archiveSummary, day);
        }
        remove.push(chunk);
      }
    }

    // Keep fine-grained derived estimates for 90 days; daily means/distributions
    // carry the historical trend forward without pretending to retain raw data.
    if (!isActive) {
      const rolled = rollupOldMetrics(session, detailMetricCutoff);
      session.metrics = rolled.metrics;
      session.dailyAggregates = rolled.dailyAggregates;
      session.compactedMetricCount = (Number(session.compactedMetricCount) || 0) + rolled.compactedMetricCount;
    }

    const removingIds = new Set(remove.map(chunk => chunk.id));
    const remainingWaveform = chunks.some(chunk => !removingIds.has(chunk.id) &&
      ((chunk.samples?.length || 0) > 0 || (chunk.imuSamples?.length || 0) > 0));
    session.rawRetentionDays = days;
    session.rawDataRetentionUpdatedAt = now;
    session.rawSampleDataAvailable = remainingWaveform;
    if (sawWaveform && !remainingWaveform) session.rawDataPrunedAt = now;
    else if (remainingWaveform) session.rawDataPrunedAt = null;
    session.compactWaveformAvailable = chunks.some(chunk => !removingIds.has(chunk.id) &&
      (chunk.resolution === 'medium' || chunk.archiveTier === 'medium'));
    session.lastDataCompactionAt = now;

    // Older v4.1 builds kept one idempotency key per compact summary. The
    // session+source deletion transaction below makes those keys unnecessary.
    delete session.dailySignalSummaryKeys;
    if (isActive) {
      await state.writeQueue.catch(() => {});
      Object.assign(state.activeSession, session);
      if (remove.length) {
        await updateSessionAndDeleteChunks(state.activeSession, remove.map(chunk => chunk.id));
      } else {
        await updateSession(state.activeSession);
      }
    } else if (remove.length) {
      await updateSessionAndDeleteChunks(session, remove.map(chunk => chunk.id));
    } else {
      await updateSession(session);
    }
    // Aggregate replacement and source cleanup are committed atomically.
    prunedChunks += remove.length;
  }
  await updateStorageUi();
  return prunedChunks;
}

async function exportAllData() {
  if (state.recording && state.activeSession) {
    flushPendingPpgMotionAssociations(true);
    await flushSamples();
    state.activeSession.rawChunksSaved = state.rawChunksSaved;
    state.activeSession.rawChunksFailed = state.rawChunksFailed;
    state.activeSession.rawDataStorageStatus = state.rawStorageWriteFailed
      ? classifyRawStorageStatus(state.rawChunksSaved, state.rawChunksFailed)
      : 'recording';
    state.activeSession.rawSampleDataAvailable = state.rawChunksSaved > 0;
    await persistSessionMetadata();
  }
  const sessions = await getAllSessions();
  const all = [];
  for (const session of sessions) {
    const chunks = await getSessionChunks(session.id);
    all.push({ session, chunks });
  }
  const payload = buildBackupPayload(all);
  const blob = new Blob([JSON.stringify(payload)], { type: 'application/json;charset=utf-8' });
  downloadBlob(blob, `pulseframe_backup_${new Date().toISOString().slice(0, 10)}.json`);
}

async function restoreBackup(file) {
  if (!file) throw new Error('Choose a PulseFrame backup first.');
  if (file.size > 250 * 1024 * 1024) throw new Error('This backup is larger than the supported 250 MB restore limit.');
  let payload;
  try { payload = JSON.parse(await file.text()); }
  catch { throw new Error('The selected file is not valid JSON.'); }
  const entries = validateBackupPayload(payload);
  if (!confirm(`Restore ${entries.length} session(s)? This replaces the current PulseFrame archive on this phone.`)) return;
  await replaceAllData(entries);
  await pruneExpiredRawData();
  state.currentDetailId = null;
  $('sessionDetail').hidden = true;
  $('historyList').hidden = false;
  setText('restoreFileName', 'Backup restored successfully.');
  await renderHistory();
  await renderAnalytics();
}

async function protectLocalStorage() {
  const persisted = await requestPersistentStorage();
  setText('storagePersistence', persisted ? 'Protected from routine eviction' : 'Browser did not grant persistent storage');
}

async function initialize() {
  await openDatabase();
  const retentionSelect = $('rawRetentionSelect');
  if (retentionSelect) retentionSelect.value = String(currentRawRetentionDays());
  updateContactUi({ status: CONTACT_STATUS.WARMING_UP, validForHr: false, validForSpo2: false, reason: 'Connect and establish optical contact' });

  // A page closed during a recording leaves an explicit incomplete session.
  const oldSessions = await getAllSessions();
  for (const session of oldSessions) {
    if (session.status === 'recording') {
      session.status = 'interrupted';
      session.endedAt = session.endedAt || Date.now();
      const savedChunks = await getSessionChunks(session.id);
      session.rawChunksSaved = savedChunks.length;
      session.rawDataStorageStatus = savedChunks.length ? 'partial' : 'not_saved';
      session.rawSampleDataAvailable = savedChunks.length > 0;
      await updateSession(session);
    }
  }

  await pruneExpiredRawData().catch(error => console.warn('Raw sample retention cleanup failed:', error));

  if (!PulseFrameBle.isSupported()) {
    setText('browserNotice', 'Web Bluetooth requires a secure HTTPS page and a supported browser. Use Chrome on Android.');
    $('connectButton').disabled = true;
  } else {
    setText('browserNotice', 'Open in Chrome on Android, enable Bluetooth, and keep this page open during monitoring.');
  }

  $('connectButton').addEventListener('click', async () => {
    try { await connectDevice(); setError(''); }
    catch (error) { setError(error.message || String(error)); }
  });

  $('disconnectButton').addEventListener('click', async () => {
    try { await disconnectDevice(); }
    catch (error) { setError(error.message || String(error)); }
  });

  $('startButton').addEventListener('click', async () => {
    try { await startRecording(); setError(''); }
    catch (error) { setError(error.message || String(error)); }
  });

  $('stopButton').addEventListener('click', async () => {
    try { await finishRecording('completed', true); setError(''); }
    catch (error) { setError(error.message || String(error)); }
  });

  document.querySelectorAll('.tab-button').forEach(button => {
    button.addEventListener('click', () => showTab(button.dataset.tab));
  });
  $('refreshHistoryButton').addEventListener('click', renderHistory);
  $('closeDetailButton').addEventListener('click', closeSessionDetail);
  $('backupButton').addEventListener('click', () => exportAllData().catch(error => setError(error.message)));
  $('persistStorageButton').addEventListener('click', () => protectLocalStorage().catch(error => setError(error.message)));
  $('rawRetentionSelect').addEventListener('change', async event => {
    const days = normalizeRetentionDays(event.target.value);
    localStorage.setItem(RAW_RETENTION_KEY, String(days));
    try {
      const pruned = await pruneExpiredRawData(days);
      setText('retentionStatus', pruned
        ? `Removed ${pruned} expired raw-data block(s). Session summaries were preserved.`
        : `Original samples are kept for ${days} days. Session summaries remain until you delete them.`);
      await renderHistory();
      await updateStorageUi();
    } catch (error) { setError(`Could not apply data retention: ${error.message}`); }
  });
  $('chooseRestoreButton').addEventListener('click', () => $('restoreFile').click());
  $('restoreFile').addEventListener('change', event => {
    const file = event.target.files?.[0] || null;
    $('restoreButton').disabled = !file;
    setText('restoreFileName', file ? `${file.name} · ${(file.size / (1024 * 1024)).toFixed(1)} MB` : 'No backup selected.');
  });
  $('restoreButton').addEventListener('click', async () => {
    try { await restoreBackup($('restoreFile').files?.[0]); setError(''); }
    catch (error) { setError(error.message || String(error)); }
  });

  window.addEventListener('resize', scheduleLiveChart);
  drawTrend($('liveChart'), []);
  drawTrend($('analyticsChart'), []);
  updateMotionUi(null, false);
  await renderHistory();
  await renderAnalytics();

  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('./sw.js').catch(error => console.warn('Service worker registration failed:', error));
  }
}

initialize().catch(error => {
  console.error(error);
  setError('PulseFrame could not initialize local storage: ' + error.message);
});
