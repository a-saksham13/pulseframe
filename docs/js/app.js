import { PulseFrameBle } from './ble.js';
import {
  openDatabase, createSession, updateSession, addChunk,
  getAllSessions, getSession, getSessionChunks,
  deleteSession, deleteSessionChunks, getStorageEstimate, requestPersistentStorage, replaceAllData
} from './database.js';
import { PpgProcessor } from './processor.js';
import { ContactMonitor, CONTACT_STATUS } from './contact-monitor.js';
import { MotionProcessor, normalizeImuPayload, associateNearestMotionSample, hasFutureMotionBracket } from './motion.js';
import { drawTrend } from './charts.js';
import { inspectSampleIndex, summarizeSession } from './session-validation.js';
import { buildBackupPayload, normalizeRetentionDays, validateBackupPayload, summarizeMovement, classifyRawStorageStatus } from './data-management.js';

const SAMPLE_RATE = 100;
const PERSIST_CHUNK_SIZE = 250;
const IMU_FUTURE_WAIT_MS = 22;
const IMU_ASSOCIATION_TIMEOUT_MS = 250;
const MAX_PPG_IMU_ASSOCIATION_MS = 65;
const APP_VERSION = '4.0.0';
const RAW_RETENTION_KEY = 'pulseframe.rawRetentionDays';

const $ = id => document.getElementById(id);
const state = {
  ble: null,
  connected: false,
  recording: false,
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
  error: ''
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
  $('stopButton').disabled = !state.recording;
  if (!connected) {
    setText('streamStatus', 'Waiting for device');
    setText('imuAvailabilityFoot', 'Connect PulseFrame to check the MPU6050');
  }
}

function updateRecordingUi() {
  $('startButton').disabled = !state.connected || state.recording;
  $('stopButton').disabled = !state.recording;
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
    samples,
    imuSamples
  };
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

async function connectDevice() {
  setError('');
  await pruneExpiredRawData().catch(error => console.warn('Raw sample retention cleanup failed:', error));

  if (!PulseFrameBle.isSupported()) {
    throw new Error('Web Bluetooth is not available here. Open the deployed HTTPS site in Chrome on Android.');
  }

  state.ble = new PulseFrameBle({
    onSamples: processPacket,
    onImu: processImuPacket,
    onPpgSync: processPpgSync,
    onDisconnect: () => {
      updateConnectionUi(false);
      if (state.recording) finishRecording('interrupted', false).catch(console.error);
    },
    onStatus: message => setText('recordingNote', message)
  });

  const deviceName = await state.ble.connect();
  updateConnectionUi(true, deviceName);
  updateMotionUi(state.lastMotionMetric, true);
  updateRecordingUi();
}

async function disconnectDevice() {
  if (state.recording) await finishRecording('interrupted', true);
  await state.ble?.disconnect();
  updateConnectionUi(false);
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
    firmware: 'PulseFrame ESP32-C3 BLE firmware M3.0.3 (PPG v1 + IMU v1 + PPG stream sync v1)',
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
    const streamClockSynced = await state.ble.startStream();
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
  if (sendStop && state.ble) {
    try { await state.ble.stopStream(); } catch (error) { console.warn('BLE stop command failed:', error); }
    // Give the final partial BLE packet time to arrive.
    await new Promise(resolve => setTimeout(resolve, 250));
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
  if (durationTimer) window.clearInterval(durationTimer);
  durationTimer = null;
  updateRecordingUi();

  await flushSamples();
  await state.writeQueue;

  const session = state.activeSession;
  session.rawChunksSaved = state.rawChunksSaved;
  session.rawChunksFailed = state.rawChunksFailed;
  session.rawDataStorageStatus = classifyRawStorageStatus(state.rawChunksSaved, state.rawChunksFailed);
  session.rawSampleDataAvailable = state.rawChunksSaved > 0;
  const lastSampleIndex = state.lastExpectedIndex === null ? null : state.lastExpectedIndex - 1;
  if (state.activeContactEvent) closeActiveContactEvent(lastSampleIndex);
  session.endedAt = Date.now();
  session.durationSeconds = Math.max(0, (session.endedAt - session.startedAt) / 1000);
  session.status = status;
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
    classifier: 'M3.0.3 session-adaptive 5-MAD motion classifier with Phase-3 resting fallback'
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
  setText('recordingNote', status === 'completed' ? 'Session saved on this phone.' : 'Session ended early. The data received so far was saved.');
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
    meta.textContent = `${coverageText}${rawText}`;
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
  $('detailContext').textContent = rawStatus;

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

  const hrPoints = (session.metrics || [])
    .filter(metric => Number.isFinite(metric.hr) && metric.quality !== 'POOR')
    .map(metric => ({ hr: metric.hr }));
  drawTrend($('detailHrChart'), hrPoints);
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
  const average = hrsMean(qualified);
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
  const totalExpected = sessions.reduce((sum, session) => sum + Math.max(0, Number(session.sampleCount) || 0) + Math.max(0, Number(session.missingSamples) || 0), 0);
  const totalReceived = sessions.reduce((sum, session) => sum + Math.max(0, Number(session.sampleCount) || 0), 0);

  setText('analyticsSessions', String(sessions.length));
  setText('analyticsHr', average === null ? '--' : String(average));
  setText('analyticsStillPulse', stillPulseMedian === null ? '--' : String(Math.round(stillPulseMedian)));
  const medianResp = medianValue(rrValues);
  setText('analyticsResp', medianResp === null ? '--' : medianResp.toFixed(1));
  setText('analyticsCoverage', coverage.length ? (coverage.reduce((a, b) => a + b, 0) / coverage.length).toFixed(1) : '--');
  setText('analyticsIntegrity', totalExpected > 0 ? (100 * totalReceived / totalExpected).toFixed(1) : '--');

  const points = [];
  for (const session of [...sessions].reverse()) {
    for (const metric of (session.metrics || [])) {
      if (Number.isFinite(metric.hr) && metric.quality !== 'POOR') points.push({ hr: metric.hr });
    }
  }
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
  setText('retentionStatus', `Original samples are kept for ${days} days. Session summaries remain until you delete them.`);
}

function currentRawRetentionDays() {
  return normalizeRetentionDays(localStorage.getItem(RAW_RETENTION_KEY), 7);
}

async function pruneExpiredRawData(days = currentRawRetentionDays()) {
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  const sessions = await getAllSessions();
  let prunedSessions = 0;
  for (const session of sessions) {
    const completedAt = Number(session.endedAt || session.startedAt);
    if (session.status === 'recording' || session.rawDataPrunedAt || !Number.isFinite(completedAt) || completedAt >= cutoff) continue;
    const chunks = await getSessionChunks(session.id);
    if (!chunks.length) continue;
    await deleteSessionChunks(session.id);
    session.rawDataPrunedAt = Date.now();
    session.rawRetentionDays = days;
    session.rawSampleDataAvailable = false;
    await updateSession(session);
    prunedSessions++;
  }
  return prunedSessions;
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
    try { await finishRecording('completed', true); }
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
        ? `Removed expired raw samples from ${pruned} session(s). Session summaries were preserved.`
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
