import { PulseFrameBle } from './ble.js';
import {
  openDatabase, createSession, updateSession, addChunk,
  getAllSessions, getSession, getSessionChunks,
  deleteSession, getStorageEstimate
} from './database.js';
import { PpgProcessor } from './processor.js';
import { drawWaveform, drawTrend } from './charts.js';

const SAMPLE_RATE = 100;
const DISPLAY_SAMPLES = 600;
const PERSIST_CHUNK_SIZE = 250;

const $ = id => document.getElementById(id);
const state = {
  ble: null,
  connected: false,
  recording: false,
  activeSession: null,
  sessionStartWallTime: 0,
  pendingSamples: [],
  nextChunkNo: 0,
  writeQueue: Promise.resolve(),
  processor: new PpgProcessor(SAMPLE_RATE),
  redDisplay: [],
  irDisplay: [],
  lastExpectedIndex: null,
  missingSamples: 0,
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
  if (!connected) setText('streamStatus', 'Waiting for device');
}

function updateRecordingUi() {
  $('startButton').disabled = !state.connected || state.recording;
  $('stopButton').disabled = !state.recording;
  $('recordingBadge').textContent = state.recording ? 'RECORDING' : 'IDLE';
  $('recordingBadge').classList.toggle('recording', state.recording);
  setText('streamStatus', state.recording ? 'Receiving PPG data' : (state.connected ? 'Connected · idle' : 'Waiting for device'));
}

function scheduleLiveChart() {
  if (chartFramePending) return;
  chartFramePending = true;
  requestAnimationFrame(() => {
    chartFramePending = false;
    drawWaveform($('liveChart'), [
      { values: state.redDisplay },
      { values: state.irDisplay }
    ], ['Filtered AC', 'Last 6 seconds']);
  });
}

function pushDisplay(redFiltered, irFiltered) {
  state.redDisplay.push(redFiltered);
  state.irDisplay.push(irFiltered);
  if (state.redDisplay.length > DISPLAY_SAMPLES) state.redDisplay.shift();
  if (state.irDisplay.length > DISPLAY_SAMPLES) state.irDisplay.shift();
  scheduleLiveChart();
}

function updateMetricUi(metric) {
  if (!metric) return;
  setText('hrValue', Number.isFinite(metric.hr) ? String(Math.round(metric.hr)) : '--');
  setText('qualityValue', metric.quality || '--');

  const score = Number.isFinite(metric.qualityScore)
    ? `Composite SQI ${metric.qualityScore.toFixed(2)} (experimental)`
    : 'Not enough samples yet';
  const consensus = metric.consensusStatus
    ? metric.consensusStatus.replaceAll('_', ' ')
    : 'warming up';
  const eventAgreement = Number.isFinite(metric.eventAgreement)
    ? ` · event agreement ${(100 * metric.eventAgreement).toFixed(0)}%`
    : '';
  setText('qualityFoot', score + eventAgreement);
  setText('hrFoot', Number.isFinite(metric.hr)
    ? `${consensus} · ${metric.selectedDetector || 'ensemble'}`
    : `${consensus} · no reportable candidate`);

  setText('piValue', Number.isFinite(metric.acDcProxyPercent)
    ? metric.acDcProxyPercent.toFixed(3) : '--');
  setText('ratioValue', Number.isFinite(metric.ratioOfRatios)
    ? metric.ratioOfRatios.toFixed(3) : '--');
  setText('ratioFoot', metric.ratioOfRatios === null || !Number.isFinite(metric.ratioOfRatios)
    ? 'Insufficient valid RED/IR beats'
    : 'Uncalibrated optical ratio · not SpO₂');
  setText('respValue', Number.isFinite(metric.respiratoryRate)
    ? metric.respiratoryRate.toFixed(1) : '--');
  setText('respFoot', metric.respiratoryStatus
    ? metric.respiratoryStatus.replaceAll('_', ' ')
    : 'Requires at least 30 seconds of usable data');
}

function enqueueChunk(samples) {
  if (!state.activeSession || samples.length === 0) return state.writeQueue;
  const chunk = {
    sessionId: state.activeSession.id,
    chunkNo: state.nextChunkNo++,
    savedAt: Date.now(),
    samples
  };
  state.writeQueue = state.writeQueue.then(() => addChunk(chunk)).catch(error => {
    console.error('IndexedDB chunk save failed:', error);
    setError('Local storage error: ' + error.message + '. Export/stop recording and check browser storage.');
  });
  return state.writeQueue;
}

function flushSamples() {
  if (!state.pendingSamples.length) return state.writeQueue;
  const samples = state.pendingSamples.splice(0, state.pendingSamples.length);
  return enqueueChunk(samples);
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

  if (state.lastExpectedIndex !== null && packet.firstSampleIndex > state.lastExpectedIndex) {
    const gap = packet.firstSampleIndex - state.lastExpectedIndex;
    state.missingSamples += gap;
    // A gap breaks filter/periodicity continuity. Restart the estimator window.
    state.processor.reset();
    setText('recordingNote', `Data gap detected (${gap} samples). Quality window restarted; raw samples are still being saved.`);
  } else if (state.lastExpectedIndex !== null && packet.firstSampleIndex < state.lastExpectedIndex) {
    // Ignore stale/duplicate packet data to avoid double-counting.
    return;
  }

  for (const sample of packet.samples) {
    if (state.lastExpectedIndex !== null && sample.sampleIndex < state.lastExpectedIndex) continue;
    const processed = state.processor.push(sample.red, sample.ir);
    pushDisplay(processed.redFiltered, processed.irFiltered);

    state.pendingSamples.push({
      sampleIndex: sample.sampleIndex,
      timeSeconds: sample.sampleIndex / SAMPLE_RATE,
      red: sample.red,
      ir: sample.ir
    });
    state.activeSession.sampleCount++;

    if (processed.metric) {
      const metric = {
        elapsedSeconds: sample.sampleIndex / SAMPLE_RATE,
        hr: processed.metric.hr,
        candidateHr: processed.metric.candidateHr,
        quality: processed.metric.quality,
        qualityScore: processed.metric.qualityScore,
        consensusStatus: processed.metric.consensusStatus,
        agreeingMethods: processed.metric.agreeingMethods,
        detectorHr: processed.metric.detectorHr,
        eventAgreement: processed.metric.eventAgreement,
        selectedDetector: processed.metric.selectedDetector,
        acDcProxyPercent: processed.metric.acDcProxyPercent,
        ratioOfRatios: processed.metric.ratioOfRatios,
        redAcDcProxyPercent: processed.metric.redAcDcProxyPercent,
        irAcDcProxyPercent: processed.metric.irAcDcProxyPercent,
        spo2Percent: null,
        spo2Status: processed.metric.spo2Status,
        respiratoryRate: processed.metric.respiratoryRate,
        respiratoryStatus: processed.metric.respiratoryStatus,
        respiratoryMethods: processed.metric.respiratoryMethods || {}
      };
      state.activeSession.metrics.push(metric);
      updateMetricUi(processed.metric);
    }

    state.lastExpectedIndex = sample.sampleIndex + 1;

    if (state.pendingSamples.length >= PERSIST_CHUNK_SIZE) {
      flushSamples();
    }
  }

  setText('sampleCountValue', state.activeSession.sampleCount.toLocaleString());
  setText('missingCountValue', state.missingSamples.toLocaleString());

  const now = Date.now();
  if (now - state.lastMetricPersistAt > 5000) {
    state.lastMetricPersistAt = now;
    persistSessionMetadata();
  }
}

async function connectDevice() {
  setError('');
  if (!PulseFrameBle.isSupported()) {
    throw new Error('Web Bluetooth is not available here. Open the deployed HTTPS site in Chrome on Android.');
  }

  state.ble = new PulseFrameBle({
    onSamples: processPacket,
    onDisconnect: () => {
      updateConnectionUi(false);
      if (state.recording) finishRecording('interrupted', false).catch(console.error);
    },
    onStatus: message => setText('recordingNote', message)
  });

  const deviceName = await state.ble.connect();
  updateConnectionUi(true, deviceName);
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
    location: $('locationSelect').value,
    sampleRate: SAMPLE_RATE,
    status: 'recording',
    sampleCount: 0,
    missingSamples: 0,
    metrics: [],
    firmware: 'PulseFrame BLE MVP v0.1',
    processing: 'PulseFrame JS ensemble M2.5.3 (100 Hz; 0.5–8 Hz morphology branch)'
  };

  state.activeSession = session;
  state.activeSession.id = await createSession(session);
  state.sessionStartWallTime = Date.now();
  state.pendingSamples = [];
  state.nextChunkNo = 0;
  state.writeQueue = Promise.resolve();
  state.processor.reset();
  state.redDisplay = [];
  state.irDisplay = [];
  state.lastExpectedIndex = null;
  state.missingSamples = 0;
  state.lastMetricPersistAt = 0;
  updateMetricUi({ hr: null, qualityScore: null, quality: 'WARMING UP', consensusStatus: 'warming_up', acDcProxyPercent: null, ratioOfRatios: null, respiratoryRate: null, respiratoryStatus: 'waiting_for_30s_of_data' });
  setText('sampleCountValue', '0');
  setText('missingCountValue', '0');
  setText('durationValue', '00:00');
  setText('recordingNote', 'Recording raw red and IR samples. Keep the sensor steady.');

  try {
    state.recording = true;
    updateRecordingUi();
    await state.ble.startStream();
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

  state.recording = false;
  if (durationTimer) window.clearInterval(durationTimer);
  durationTimer = null;
  updateRecordingUi();

  await flushSamples();
  await state.writeQueue;

  const session = state.activeSession;
  session.endedAt = Date.now();
  session.durationSeconds = Math.max(0, (session.endedAt - session.startedAt) / 1000);
  session.status = status;
  session.missingSamples = state.missingSamples;
  await updateSession(session);

  state.activeSession = null;
  setText('recordingNote', status === 'completed' ? 'Recording saved on this phone.' : 'Recording ended early; received data was saved.');
  setText('streamStatus', state.connected ? 'Connected · idle' : 'Device disconnected');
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
    title.textContent = `${session.location || 'unknown'} · ${session.status || 'recording'}`;
    const date = document.createElement('small');
    date.textContent = new Date(session.startedAt).toLocaleString();
    left.append(title, date);
    const right = document.createElement('div');
    right.className = 'history-right';
    const hrs = (session.metrics || []).filter(m => Number.isFinite(m.hr) && m.quality !== 'POOR');
    const avg = hrsMean(hrs);
    const value = document.createElement('strong');
    value.textContent = avg === null ? '-- BPM' : `${avg} BPM`;
    const meta = document.createElement('small');
    meta.textContent = `${(session.sampleCount || 0).toLocaleString()} samples`;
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
  if (!values.length) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

async function openSessionDetail(sessionId) {
  const session = await getSession(sessionId);
  if (!session) return;
  const chunks = await getSessionChunks(sessionId);
  const samples = chunks.flatMap(chunk => chunk.samples || []);
  state.currentDetailId = Number(sessionId);
  $('historyList').hidden = true;
  $('historyEmpty').hidden = true;
  $('sessionDetail').hidden = false;
  setText('detailTitle', `${session.location || 'Unknown'} recording`);
  setText('detailSubtitle', `${new Date(session.startedAt).toLocaleString()} · ${formatDuration(session.durationSeconds || 0)} · ${session.status}`);

  const validMetrics = (session.metrics || []).filter(m => Number.isFinite(m.hr) && m.quality !== 'POOR');
  const avg = hrsMean(validMetrics);
  const piValues = (session.metrics || []).filter(m => m.quality !== 'POOR').map(m => m.acDcProxyPercent).filter(Number.isFinite);
  const ratioValues = (session.metrics || []).filter(m => m.quality !== 'POOR').map(m => m.ratioOfRatios).filter(Number.isFinite);
  const rrValues = (session.metrics || []).map(m => m.respiratoryRate).filter(Number.isFinite);
  const chips = [
    ['Samples', (session.sampleCount || samples.length).toLocaleString()],
    ['Average candidate HR', avg === null ? '--' : `${avg} BPM`],
    ['Mean IR AC/DC proxy', piValues.length ? `${(piValues.reduce((a, b) => a + b, 0) / piValues.length).toFixed(3)}%` : '--'],
    ['Median R ratio', ratioValues.length ? medianValue(ratioValues).toFixed(3) : '--'],
    ['RR research windows', String(rrValues.length)],
    ['Missing', String(session.missingSamples || 0)]
  ];
  $('detailMetrics').innerHTML = '';
  for (const [label, value] of chips) {
    const chip = document.createElement('span');
    chip.className = 'detail-chip';
    chip.textContent = `${label}: `;
    const strong = document.createElement('strong');
    strong.textContent = value;
    chip.append(strong);
    $('detailMetrics').append(chip);
  }
  const stride = Math.max(1, Math.ceil(samples.length / 1200));
  const red = [], ir = [];
  for (let i = 0; i < samples.length; i += stride) {
    red.push(samples[i].red);
    ir.push(samples[i].ir);
  }
  drawWaveform($('detailChart'), [
    { values: removeMean(red) },
    { values: removeMean(ir) }
  ], ['Raw AC preview', 'Downsampled']);
  $('exportCsvButton').onclick = () => exportSessionCsv(session, samples);
  $('deleteSessionButton').onclick = async () => {
    if (!confirm('Delete this session and its raw samples from this browser?')) return;
    await deleteSession(sessionId);
    closeSessionDetail();
    await renderHistory();
    await renderAnalytics();
  };
}

function removeMean(values) {
  if (!values.length) return values;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return values.map(value => value - mean);
}

function closeSessionDetail() {
  state.currentDetailId = null;
  $('sessionDetail').hidden = true;
  $('historyList').hidden = false;
  renderHistory();
}

function exportSessionCsv(session, samples) {
  const lines = ['sample_index,time_s,red,ir'];
  for (const sample of samples) {
    lines.push(`${sample.sampleIndex},${sample.timeSeconds.toFixed(3)},${sample.red},${sample.ir}`);
  }
  const blob = new Blob([lines.join('\n') + '\n'], { type: 'text/csv;charset=utf-8' });
  downloadBlob(blob, `pulseframe_${session.location || 'session'}_${session.id}.csv`);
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
  const piValues = allMetrics.filter(metric => metric.quality !== 'POOR' && Number.isFinite(metric.acDcProxyPercent)).map(metric => metric.acDcProxyPercent);
  const rrValues = allMetrics.filter(metric => Number.isFinite(metric.respiratoryRate)).map(metric => metric.respiratoryRate);
  setText('analyticsSessions', String(sessions.length));
  setText('analyticsHr', average === null ? '--' : String(average));
  setText('analyticsPi', piValues.length ? (piValues.reduce((a, b) => a + b, 0) / piValues.length).toFixed(3) : '--');
  setText('analyticsResp', String(rrValues.length));
  setText('analyticsSamples', sessions.reduce((sum, session) => sum + (session.sampleCount || 0), 0).toLocaleString());

  const points = [];
  for (const session of [...sessions].reverse()) {
    for (const metric of (session.metrics || [])) {
      if (Number.isFinite(metric.hr) && metric.quality !== 'POOR') {
        points.push({ hr: metric.hr });
      }
    }
  }
  drawTrend($('analyticsChart'), points.slice(-120));

  const estimate = await getStorageEstimate();
  if (estimate && Number.isFinite(estimate.usage)) {
    setText('storageEstimate', `${(estimate.usage / (1024 * 1024)).toFixed(1)} MB used`);
  } else {
    setText('storageEstimate', 'Unavailable');
  }
}

async function exportAllData() {
  const sessions = await getAllSessions();
  const all = [];
  for (const session of sessions) {
    const chunks = await getSessionChunks(session.id);
    all.push({ session, chunks });
  }
  const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), sessions: all }, null, 2)], {
    type: 'application/json;charset=utf-8'
  });
  downloadBlob(blob, `pulseframe_backup_${new Date().toISOString().slice(0, 10)}.json`);
}

async function initialize() {
  await openDatabase();

  // A page closed during a recording leaves an explicit incomplete session.
  const oldSessions = await getAllSessions();
  for (const session of oldSessions) {
    if (session.status === 'recording') {
      session.status = 'interrupted';
      session.endedAt = session.endedAt || Date.now();
      await updateSession(session);
    }
  }

  if (!PulseFrameBle.isSupported()) {
    setText('browserNotice', 'Web Bluetooth requires a secure HTTPS page and a supported browser. Use Chrome on Android.');
    $('connectButton').disabled = true;
  } else {
    setText('browserNotice', 'Use Chrome on Android. Bluetooth must be enabled; keep this page open during recording.');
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

  window.addEventListener('resize', scheduleLiveChart);
  drawWaveform($('liveChart'), [], []);
  drawTrend($('analyticsChart'), []);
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
