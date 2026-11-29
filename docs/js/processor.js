/*
 * PulseFrame browser-side PPG processor, M2.5.5.
 *
 * The detector/filter logic is an independent JavaScript adaptation of the
 * M2.5.2 Python reference implementation. It is intended for engineering
 * comparison, not medical measurement. It is not claimed to be bit-identical
 * to SciPy or the official MSPTDfast implementation.
 *
 * Fixed acquisition profile: 100 Hz, MAX30102 RED + IR.
 */

const HR_MIN = 40;
const HR_MAX = 200;
const EVENT_TOLERANCE_SECONDS = 0.15;
const CONSENSUS_TOLERANCE_BPM = 5;
const SAMPLE_RATES_SUPPORTED = Object.freeze([25, 100]);
const SAMPLE_RATE_SUPPORTED = 100;
const TWO_PI = 2 * Math.PI;

// scipy.signal.butter(2, [0.5, 8], btype='bandpass', fs=100, output='sos')
const MORPHOLOGY_SOS = [
  [0.04125353724172032, 0.08250707448344065, 0.04125353724172032, 1.0, -1.3658733439558506, 0.5369260460749358],
  [1.0, -2.0, 1.0, 1.0, -1.9561871343633086, 0.9572675752592231]
];

// scipy.signal.butter(3, [0.5, 4], btype='bandpass', fs=100, output='sos')
const HR_SOS = [
  [1.0794898220693148e-3, 2.1589796441386297e-3, 1.0794898220693148e-3, 1.0, -1.7720892400740829, 0.82478879590079845],
  [1.0, 0.0, -1.0, 1.0, -1.7940163154176096, 0.80115107055875112],
  [1.0, -2.0, 1.0, 1.0, -1.9728975520867649, 0.97395848997384749]
];

// 25 Hz archive filters are generated with the same Butterworth definitions.
const MORPHOLOGY_SOS_25 = [
  [0.39133577250176854, 0.7826715450035371, 0.39133577250176854, 1.0, 0.48628855869959664, 0.23359467496937325],
  [1.0, -2.0, 1.0, 1.0, -1.822637460649339, 0.8382713034083783]
];
const HR_SOS_25 = [
  [0.041876828234771755, 0.08375365646954351, 0.041876828234771755, 1.0, -0.842898146053723, 0.49397710799123395],
  [1.0, 0.0, -1.0, 1.0, -1.2690874792376394, 0.3600221530957565],
  [1.0, -2.0, 1.0, 1.0, -1.882140396438565, 0.8983732290144412]
];

// scipy.signal.butter(3, [0.1, 0.6], btype='bandpass', fs=4, output='sos')
const RESP_SOS = [
  [0.03168934384971105, 0.06337868769942209, 0.03168934384971105, 1.0, -0.952569892945618, 0.5409021325674999],
  [1.0, 0.0, -1.0, 1.0, -1.305165058669433, 0.41421356237309503],
  [1.0, -2.0, 1.0, 1.0, -1.8574631220378688, 0.8829550140716402]
];

function mean(x) {
  if (!x.length) return 0;
  let s = 0;
  for (const v of x) s += v;
  return s / x.length;
}

function median(values) {
  if (!values.length) return NaN;
  const a = [...values].sort((x, y) => x - y);
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

function std(x) {
  if (x.length < 2) return 0;
  const m = mean(x);
  let s = 0;
  for (const v of x) s += (v - m) ** 2;
  return Math.sqrt(s / x.length);
}

function mad(values, center = median(values)) {
  if (!values.length || !Number.isFinite(center)) return NaN;
  return 1.4826 * median(values.map(v => Math.abs(v - center)));
}

function clamp(x, lo, hi) {
  return Math.max(lo, Math.min(hi, x));
}

function trapezoid(values, xValues) {
  if (values.length < 2 || xValues.length !== values.length) return 0;
  let area = 0;
  for (let i = 1; i < values.length; i++) {
    area += 0.5 * (values[i] + values[i - 1]) * (xValues[i] - xValues[i - 1]);
  }
  return area;
}

function reverseArray(values) {
  const out = new Array(values.length);
  for (let i = 0; i < values.length; i++) out[i] = values[values.length - 1 - i];
  return out;
}

function sosFilter(input, sos) {
  let data = Array.from(input);
  for (const section of sos) {
    const [b0, b1, b2, , a1, a2] = section;
    const first = data.length ? data[0] : 0;
    const dcDen = 1 + a1 + a2;
    const dcGain = Math.abs(dcDen) > 1e-12
      ? (b0 + b1 + b2) / dcDen : 0;
    const steadyY = dcGain * first;
    let z1 = steadyY - b0 * first;
    let z2 = b2 * first - a2 * steadyY;
    const out = new Array(data.length);
    for (let i = 0; i < data.length; i++) {
      const x = data[i];
      const y = b0 * x + z1;
      z1 = b1 * x - a1 * y + z2;
      z2 = b2 * x - a2 * y;
      out[i] = y;
    }
    data = out;
  }
  return data;
}

function sosFiltFilt(input, sos, requestedPad = 15) {
  const x = Array.from(input, Number);
  if (x.length < 20) throw new Error('At least 20 samples are required for filtering.');
  const pad = Math.min(requestedPad, x.length - 2);
  const extended = [];
  for (let i = pad; i >= 1; i--) extended.push(2 * x[0] - x[i]);
  extended.push(...x);
  for (let i = 1; i <= pad; i++) extended.push(2 * x[x.length - 1] - x[x.length - 1 - i]);
  const forward = sosFilter(extended, sos);
  const backward = sosFilter(reverseArray(forward), sos);
  const restored = reverseArray(backward);
  return restored.slice(pad, pad + x.length);
}

export function bandpassPpg(signal, branch = 'morphology', fs = SAMPLE_RATE_SUPPORTED) {
  if (!SAMPLE_RATES_SUPPORTED.includes(fs)) throw new Error(`Unsupported PPG sample rate: ${fs} Hz.`);
  const morphologySos = fs === 25 ? MORPHOLOGY_SOS_25 : MORPHOLOGY_SOS;
  const hrSos = fs === 25 ? HR_SOS_25 : HR_SOS;
  if (branch === 'hr') return sosFiltFilt(signal, hrSos);
  if (branch === 'morphology') return sosFiltFilt(signal, morphologySos);
  throw new Error(`Unknown PPG filter branch: ${branch}`);
}

function findPeaks(signal, options = {}) {
  const x = signal;
  const distance = Math.max(1, Math.floor(options.distance || 1));
  const minProminence = options.prominence ?? 0;
  const candidates = [];

  for (let i = 1; i < x.length - 1; i++) {
    if (!(x[i] > x[i - 1] && x[i] >= x[i + 1])) continue;
    const height = x[i];
    let leftMin = height;
    for (let j = i - 1; j >= 0; j--) {
      if (x[j] > height) break;
      if (x[j] < leftMin) leftMin = x[j];
    }
    let rightMin = height;
    for (let j = i + 1; j < x.length; j++) {
      if (x[j] > height) break;
      if (x[j] < rightMin) rightMin = x[j];
    }
    const prominence = height - Math.max(leftMin, rightMin);
    if (prominence >= minProminence) candidates.push({ index: i, height, prominence });
  }

  // scipy find_peaks distance pruning removes lower peaks first.
  candidates.sort((a, b) => b.height - a.height || a.index - b.index);
  const selected = [];
  for (const item of candidates) {
    if (selected.every(other => Math.abs(other.index - item.index) >= distance)) {
      selected.push(item);
    }
  }
  selected.sort((a, b) => a.index - b.index);
  return {
    peaks: selected.map(p => p.index),
    prominences: selected.map(p => p.prominence)
  };
}

function uniformFilterNearest(x, size) {
  const n = x.length;
  const out = new Array(n).fill(0);
  const left = Math.floor(size / 2);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let k = 0; k < size; k++) {
      const idx = clamp(i - left + k, 0, n - 1);
      sum += x[idx];
    }
    out[i] = sum / size;
  }
  return out;
}

function trueRuns(mask) {
  const runs = [];
  let start = -1;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] && start < 0) start = i;
    if (!mask[i] && start >= 0) {
      runs.push([start, i]);
      start = -1;
    }
  }
  if (start >= 0) runs.push([start, mask.length]);
  return runs;
}

function linearDetrend(x) {
  const n = x.length;
  if (n < 2) return [...x];
  const xm = (n - 1) / 2;
  const ym = mean(x);
  let num = 0, den = 0;
  for (let i = 0; i < n; i++) {
    num += (i - xm) * (x[i] - ym);
    den += (i - xm) ** 2;
  }
  const slope = den ? num / den : 0;
  const intercept = ym - slope * xm;
  return x.map((v, i) => v - (intercept + slope * i));
}

function intervalSummary(peaks, fs) {
  const unique = [...new Set(peaks.map(Number))].sort((a, b) => a - b);
  const empty = {
    peaks: unique, ibiSeconds: [], ibiMidpointSeconds: [], ibiAccepted: [],
    acceptedIbiSeconds: [], hrBpm: null, hrMadBpm: null,
    regularity: 0, acceptedIntervalFraction: 0
  };
  if (unique.length < 3) return empty;
  const ibi = [];
  const midpoints = [];
  for (let i = 1; i < unique.length; i++) {
    ibi.push((unique[i] - unique[i - 1]) / fs);
    midpoints.push((unique[i] + unique[i - 1]) / (2 * fs));
  }
  const bpm = ibi.map(v => 60 / Math.max(v, 1e-9));
  const inRange = bpm.map(v => v >= HR_MIN && v <= HR_MAX);
  const candidates = ibi.filter((_, i) => inRange[i]);
  const center = median(candidates);
  let accepted = [...inRange];
  if (Number.isFinite(center)) {
    const spread = mad(candidates, center);
    const tolerance = Math.max(3 * spread, 0.20 * center, 0.12);
    accepted = accepted.map((ok, i) => ok && Math.abs(ibi[i] - center) <= tolerance);
  }
  const good = ibi.filter((_, i) => accepted[i]);
  let hr = null, bpmMad = null, regularity = 0;
  if (good.length >= 2) {
    const medIbi = median(good);
    const bpmGood = good.map(v => 60 / v);
    const medBpm = median(bpmGood);
    bpmMad = mad(bpmGood, medBpm);
    const ibiMad = mad(good, medIbi);
    regularity = clamp(1 - (ibiMad / Math.max(medIbi, 1e-9)) / 0.45, 0, 1);
    hr = 60 / medIbi;
  }
  return {
    peaks: unique,
    ibiSeconds: ibi,
    ibiMidpointSeconds: midpoints,
    ibiAccepted: accepted,
    acceptedIbiSeconds: good,
    hrBpm: hr,
    hrMadBpm: bpmMad,
    regularity,
    acceptedIntervalFraction: accepted.length ? accepted.filter(Boolean).length / accepted.length : 0
  };
}

function candidateScore(peaks, oriented, fs) {
  const info = intervalSummary(peaks, fs);
  if (info.hrBpm === null) return 0;
  const lag = Math.round(median(info.acceptedIbiSeconds) * fs);
  let periodicity = 0;
  if (lag > 0 && lag < Math.floor(oriented.length / 2)) {
    const a = oriented.slice(0, -lag);
    const b = oriented.slice(lag);
    const ma = mean(a), mb = mean(b);
    let num = 0, da = 0, db = 0;
    for (let i = 0; i < a.length; i++) {
      const va = a[i] - ma, vb = b[i] - mb;
      num += va * vb; da += va * va; db += vb * vb;
    }
    const denominator = Math.sqrt(da * db);
    periodicity = denominator > 0 ? clamp(num / denominator, 0, 1) : 0;
  }
  return 0.55 * info.regularity + 0.35 * periodicity + 0.10 * info.acceptedIntervalFraction;
}

function selectPolarity(candidates) {
  return [...candidates].sort((a, b) => b.score - a.score || b.polarity - a.polarity)[0];
}

function detectProminence(signal, fs, forcedPolarity = null) {
  const polarities = forcedPolarity === null ? [1, -1] : [forcedPolarity];
  const candidates = [];
  const minDistance = Math.max(1, Math.floor(fs * 60 / HR_MAX));
  for (const polarity of polarities) {
    const oriented = signal.map(v => polarity * v);
    const scale = std(oriented);
    const found = scale < 1e-9
      ? { peaks: [], prominences: [] }
      : findPeaks(oriented, { distance: minDistance, prominence: Math.max(0.30 * scale, 1e-8) });
    const score = candidateScore(found.peaks, oriented, fs);
    candidates.push({ polarity, peaks: found.peaks, prominences: found.prominences, score });
  }
  const selected = selectPolarity(candidates);
  return { ...intervalSummary(selected.peaks, fs), method: 'prominence', polarity: selected.polarity,
    score: selected.score, prominences: selected.prominences };
}

function detectElgendiOne(signal, fs, polarity) {
  const z = signal.map(v => polarity * v);
  const positive = z.map(v => Math.max(v, 0));
  const squared = positive.map(v => v * v);
  const peakWindow = Math.max(1, Math.round(0.111 * fs));
  const beatWindow = Math.max(1, Math.round(0.667 * fs));
  const maPeak = uniformFilterNearest(squared, peakWindow);
  const maBeat = uniformFilterNearest(squared, beatWindow);
  const offset = 0.02 * mean(squared);
  const active = maPeak.map((v, i) => v > maBeat[i] + offset);
  const blocks = trueRuns(active);
  const candidates = [];
  for (const [start, end] of blocks) {
    if (end - start < peakWindow) continue;
    const segment = z.slice(start, end);
    const local = findPeaks(segment, { distance: 1, prominence: 0 });
    if (local.peaks.length) {
      let best = 0;
      for (let i = 1; i < local.peaks.length; i++) {
        if (local.prominences[i] > local.prominences[best]) best = i;
      }
      candidates.push(start + local.peaks[best]);
    }
  }
  const minDelay = Math.max(1, Math.round(0.300 * fs));
  const kept = [];
  for (const peak of candidates) {
    if (!kept.length || peak - kept[kept.length - 1] > minDelay) kept.push(peak);
    else if (z[peak] > z[kept[kept.length - 1]]) kept[kept.length - 1] = peak;
  }
  const score = candidateScore(kept, z, fs);
  return { ...intervalSummary(kept, fs), method: 'elgendi_erma', polarity, score, prominences: [] };
}

function detectElgendi(signal, fs, forcedPolarity = null) {
  const polarities = forcedPolarity === null ? [1, -1] : [forcedPolarity];
  return polarities.map(p => detectElgendiOne(signal, fs, p))
    .sort((a, b) => b.score - a.score || b.polarity - a.polarity)[0];
}

function msptdOneWindow(signal, fs, minHrBpm = 30) {
  const x = linearDetrend(signal);
  const n = x.length;
  if (n < 20) return { peaks: [], onsets: [] };
  const L = Math.ceil(n / 2) - 1;
  const duration = n / fs;
  const maxScale = Math.min(L, Math.floor(L / ((minHrBpm / 60) * duration)));
  if (maxScale < 1) return { peaks: [], onsets: [] };
  const mmax = Array.from({ length: maxScale }, () => new Uint8Array(n));
  const mmin = Array.from({ length: maxScale }, () => new Uint8Array(n));
  const gammaMax = new Array(maxScale).fill(0);
  const gammaMin = new Array(maxScale).fill(0);
  for (let k = 1; k <= maxScale; k++) {
    const rowMax = mmax[k - 1], rowMin = mmin[k - 1];
    for (let center = k; center < n - k; center++) {
      if (x[center] > x[center - k] && x[center] > x[center + k]) {
        rowMax[center] = 1; gammaMax[k - 1]++;
      }
      if (x[center] < x[center - k] && x[center] < x[center + k]) {
        rowMin[center] = 1; gammaMin[k - 1]++;
      }
    }
  }
  let lambdaMax = 0, lambdaMin = 0;
  for (let i = 1; i < maxScale; i++) {
    if (gammaMax[i] > gammaMax[lambdaMax]) lambdaMax = i;
    if (gammaMin[i] > gammaMin[lambdaMin]) lambdaMin = i;
  }
  const peaks = [], onsets = [];
  for (let col = 0; col < n; col++) {
    let allMax = true, allMin = true;
    for (let row = 0; row <= lambdaMax; row++) if (!mmax[row][col]) { allMax = false; break; }
    for (let row = 0; row <= lambdaMin; row++) if (!mmin[row][col]) { allMin = false; break; }
    if (allMax) peaks.push(col);
    if (allMin) onsets.push(col);
  }
  return { peaks, onsets };
}

function mergeNearbyPeaks(peaks, signal, minDistance) {
  const sorted = [...new Set(peaks)].sort((a, b) => a - b);
  if (!sorted.length) return [];
  const merged = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const p = sorted[i], lastIndex = merged.length - 1, last = merged[lastIndex];
    if (p - last < minDistance) {
      if (signal[p] > signal[last]) merged[lastIndex] = p;
    } else merged.push(p);
  }
  return merged;
}

function detectMsptdFast(signal, fs, forcedPolarity = null) {
  const polarities = forcedPolarity === null ? [1, -1] : [forcedPolarity];
  const factor = fs > 20 ? Math.max(1, Math.floor(fs / 20)) : 1;
  const dsFs = fs / factor;
  const windowSeconds = 6;
  const overlap = 0.20;
  const winN = Math.max(20, Math.round(windowSeconds * fs));
  const stepN = Math.max(1, Math.round(windowSeconds * (1 - overlap) * fs));
  let starts;
  if (signal.length <= winN) starts = [0];
  else {
    starts = [];
    for (let s = 0; s <= signal.length - winN; s += stepN) starts.push(s);
    const finalStart = signal.length - winN;
    if (starts[starts.length - 1] !== finalStart) starts.push(finalStart);
  }
  const candidates = [];
  for (const polarity of polarities) {
    const oriented = signal.map(v => polarity * v);
    const allPeaks = [];
    const radius = Math.max(1, Math.round(0.05 * fs));
    for (const start of starts) {
      const end = Math.min(signal.length, start + winN);
      const win = oriented.slice(start, end);
      if (win.length < 4 * fs) continue;
      const downsampled = [];
      for (let i = 0; i < win.length; i += factor) downsampled.push(win[i]);
      const detected = msptdOneWindow(downsampled, dsFs, 30);
      for (const candidate of detected.peaks) {
        const original = start + candidate * factor;
        const lo = Math.max(start, original - radius);
        const hi = Math.min(end, original + radius + 1);
        if (hi > lo) {
          let best = lo;
          for (let j = lo + 1; j < hi; j++) if (oriented[j] > oriented[best]) best = j;
          allPeaks.push(best);
        }
      }
    }
    const peaks = mergeNearbyPeaks(allPeaks, oriented, Math.max(1, Math.floor(fs * 60 / HR_MAX)));
    const score = candidateScore(peaks, oriented, fs);
    candidates.push({ polarity, peaks, score });
  }
  const selected = [...candidates].sort((a, b) => b.score - a.score || b.polarity - a.polarity)[0];
  return { ...intervalSummary(selected.peaks, fs), method: 'msptd_fast_v2', polarity: selected.polarity,
    score: selected.score, prominences: [], windowStarts: starts, downsampleFactor: factor };
}

function chooseCommonPolarity(detectors) {
  const votes = Object.values(detectors).map(item => item.polarity);
  const positive = votes.filter(v => v === 1).length;
  const negative = votes.filter(v => v === -1).length;
  if (positive !== negative) return positive > negative ? 1 : -1;
  const score = { 1: 0, '-1': 0 };
  for (const item of Object.values(detectors)) score[item.polarity] += item.score;
  return score[1] >= score[-1] ? 1 : -1;
}

function detectAll(signal, fs) {
  const x = bandpassPpg(signal, 'morphology', fs);
  const preliminary = {
    prominence: detectProminence(x, fs),
    elgendi_erma: detectElgendi(x, fs),
    msptd_fast_v2: detectMsptdFast(x, fs)
  };
  const polarity = chooseCommonPolarity(preliminary);
  const final = {
    prominence: detectProminence(x, fs, polarity),
    elgendi_erma: detectElgendi(x, fs, polarity),
    msptd_fast_v2: detectMsptdFast(x, fs, polarity)
  };
  for (const item of Object.values(final)) {
    item.polarityVote = polarity;
    item.preliminaryPolarities = Object.fromEntries(Object.entries(preliminary).map(([name, result]) => [name, result.polarity]));
  }
  return { filtered: x, polarity, detectors: final };
}

function matchPeakEvents(peaksA, peaksB, fs, toleranceSeconds = EVENT_TOLERANCE_SECONDS) {
  const a = [...new Set(peaksA)].sort((x, y) => x - y);
  const b = [...new Set(peaksB)].sort((x, y) => x - y);
  const tolerance = Math.max(1, Math.round(toleranceSeconds * fs));
  let i = 0, j = 0, matched = 0;
  const diffs = [];
  while (i < a.length && j < b.length) {
    const delta = a[i] - b[j];
    if (Math.abs(delta) <= tolerance) {
      matched++; diffs.push(Math.abs(delta) / fs); i++; j++;
    } else if (delta < 0) i++;
    else j++;
  }
  const precision = a.length ? matched / a.length : 0;
  const recall = b.length ? matched / b.length : 0;
  const f1 = precision + recall ? 2 * precision * recall / (precision + recall) : 0;
  return { matchedEvents: matched, eventsA: a.length, eventsB: b.length,
    precisionA: precision, recallB: recall, f1Concordance: f1,
    medianTimingDifferenceMs: diffs.length ? median(diffs) * 1000 : null,
    toleranceMs: tolerance * 1000 / fs };
}

function detectorHrConsensus(detectors, toleranceBpm = CONSENSUS_TOLERANCE_BPM) {
  const valid = Object.entries(detectors).filter(([, result]) => Number.isFinite(result.hrBpm));
  if (valid.length < 2) return { hrBpm: null, status: 'insufficient_detector_outputs', agreeingMethods: valid.map(([name]) => name), detectorRangeBpm: null };
  for (let size = valid.length; size >= 2; size--) {
    let best = null;
    const combos = combinations(valid, size);
    for (const subset of combos) {
      const vals = subset.map(([, result]) => result.hrBpm);
      const spread = Math.max(...vals) - Math.min(...vals);
      if (spread <= toleranceBpm && (!best || spread < best.spread)) best = { subset, spread };
    }
    if (best) {
      const all = valid.map(([, result]) => result.hrBpm);
      return {
        hrBpm: median(best.subset.map(([, result]) => result.hrBpm)),
        status: best.subset.length === valid.length ? 'full_consensus' : 'partial_consensus',
        agreeingMethods: best.subset.map(([name]) => name),
        detectorRangeBpm: Math.max(...all) - Math.min(...all),
        agreeingRangeBpm: best.spread
      };
    }
  }
  const vals = valid.map(([, result]) => result.hrBpm);
  return { hrBpm: null, status: 'detectors_disagree_review', agreeingMethods: [], detectorRangeBpm: Math.max(...vals) - Math.min(...vals) };
}

function combinations(items, size) {
  const result = [];
  function visit(start, chosen) {
    if (chosen.length === size) { result.push(chosen); return; }
    for (let i = start; i <= items.length - (size - chosen.length); i++) visit(i + 1, [...chosen, items[i]]);
  }
  visit(0, []);
  return result;
}

function pairwiseAgreement(detectors, fs) {
  const names = Object.keys(detectors);
  const pairs = [];
  for (let i = 0; i < names.length; i++) {
    for (let j = i + 1; j < names.length; j++) {
      pairs.push({ first: names[i], second: names[j], ...matchPeakEvents(detectors[names[i]].peaks, detectors[names[j]].peaks, fs) });
    }
  }
  return pairs;
}

function selectDetector(detectors, consensus) {
  let names = consensus.agreeingMethods || [];
  let eligible = names.filter(name => detectors[name]);
  if (!eligible.length) eligible = Object.entries(detectors)
    .filter(([, r]) => r.hrBpm !== null && r.peaks.length >= 5)
    .map(([name]) => name);
  if (!eligible.length) eligible = Object.keys(detectors);
  eligible.sort((a, b) => (detectors[b].score - detectors[a].score) || (detectors[b].regularity - detectors[a].regularity));
  return eligible[0];
}

function templateCorrelation(filteredOriented, peaks, pointsPerBeat = 100) {
  if (peaks.length < 5) return { medianCorrelation: NaN, templateCount: 0 };
  const phases = Array.from({ length: pointsPerBeat }, (_, i) => i / (pointsPerBeat - 1));
  const templates = [];
  for (let i = 1; i < peaks.length - 1; i++) {
    const left = Math.trunc((peaks[i - 1] + peaks[i]) / 2);
    const right = Math.trunc((peaks[i] + peaks[i + 1]) / 2);
    if (right - left < 8 || left < 0 || right > filteredOriented.length) continue;
    const segment = filteredOriented.slice(left, right);
    const row = phases.map(phase => {
      const p = phase * (segment.length - 1);
      const lo = Math.floor(p), hi = Math.min(segment.length - 1, lo + 1);
      return segment[lo] + (segment[hi] - segment[lo]) * (p - lo);
    });
    const m = mean(row), centered = row.map(v => v - m), sd = std(centered);
    if (sd > 1e-9) templates.push(centered.map(v => v / sd));
  }
  if (templates.length < 3) return { medianCorrelation: NaN, templateCount: templates.length };
  const medTemplate = phases.map((_, i) => median(templates.map(row => row[i])));
  const centeredMed = medTemplate.map(v => v - mean(medTemplate));
  const medNorm = Math.sqrt(centeredMed.reduce((s, v) => s + v * v, 0));
  if (medNorm < 1e-9) return { medianCorrelation: NaN, templateCount: templates.length };
  const normalizedMedian = centeredMed.map(v => v / medNorm);
  const correlations = templates.map(row => {
    const centered = row.map(v => v - mean(row));
    const norm = Math.sqrt(centered.reduce((s, v) => s + v * v, 0));
    return norm > 1e-9 ? centered.reduce((s, v, i) => s + (v / norm) * normalizedMedian[i], 0) : NaN;
  }).filter(Number.isFinite);
  return { medianCorrelation: correlations.length ? median(correlations) : NaN, templateCount: correlations.length };
}

function pulseAmplitudeMetrics(raw, orientedFiltered, peaks, fs) {
  if (peaks.length < 3) return { acDcProxyPercent: NaN, medianPulseAc: NaN, medianDc: NaN, beats: 0 };
  const troughResult = findPeaks(orientedFiltered.map(v => -v), {
    distance: Math.max(1, Math.round(0.30 * fs)),
    prominence: Math.max(0.10 * std(orientedFiltered), 1e-9)
  });
  const troughs = troughResult.peaks;
  const ratios = [], acs = [], dcs = [];
  for (let k = 1; k < troughs.length; k++) {
    const left = troughs[k - 1], right = troughs[k];
    if (right - left < Math.round(0.30 * fs)) continue;
    const inside = peaks.filter(p => p > left && p < right);
    if (!inside.length) continue;
    const peak = inside.reduce((best, p) => orientedFiltered[p] > orientedFiltered[best] ? p : best, inside[0]);
    const lo = left + Math.max(1, Math.trunc(0.10 * (right - left)));
    const hi = right - Math.max(1, Math.trunc(0.10 * (right - left)));
    if (hi <= lo) continue;
    let bestAc = -1, bestDc = NaN;
    for (let i = lo; i < hi; i++) {
      const f = (i - left) / (right - left);
      const dc = raw[left] + f * (raw[right] - raw[left]);
      const deviation = Math.abs(raw[i] - dc);
      if (deviation > bestAc) { bestAc = deviation; bestDc = dc; }
    }
    if (bestDc > 0 && bestAc > 0) {
      ratios.push(100 * bestAc / bestDc);
      acs.push(bestAc); dcs.push(bestDc);
    }
  }
  return {
    acDcProxyPercent: ratios.length ? median(ratios) : NaN,
    medianPulseAc: acs.length ? median(acs) : NaN,
    medianDc: dcs.length ? median(dcs) : NaN,
    beats: ratios.length
  };
}

function computeQuality(raw, filtered, fs, peaks, regularity, polarity, missingFraction, agreement) {
  const zeroFraction = raw.filter(x => x <= 0).length / raw.length;
  const clippedFraction = raw.filter(x => x >= 262141).length / raw.length;
  let flatCount = 0;
  for (let i = 1; i < raw.length; i++) if (raw[i] === raw[i - 1]) flatCount++;
  const flatFraction = raw.length > 1 ? flatCount / (raw.length - 1) : 1;
  let integrity = 1;
  integrity -= Math.min(Math.max(missingFraction, 0) * 10, 0.5);
  integrity -= Math.min(zeroFraction * 2, 0.5);
  integrity -= Math.min(clippedFraction * 5, 0.5);
  integrity -= Math.min(Math.max(flatFraction - 0.02, 0), 0.5);
  integrity = clamp(integrity, 0, 1);

  const oriented = filtered.map(v => v * polarity);
  const template = templateCorrelation(oriented, peaks);
  const templateUnit = Number.isFinite(template.medianCorrelation)
    ? clamp((template.medianCorrelation + 1) / 2, 0, 1) : 0;
  const amplitude = pulseAmplitudeMetrics(raw, oriented, peaks, fs);
  const pulsatilityUnit = Number.isFinite(amplitude.acDcProxyPercent)
    ? clamp(Math.log1p(Math.max(amplitude.acDcProxyPercent, 0)) / Math.log1p(2), 0, 1) : 0;
  const score = clamp(
    0.25 * integrity + 0.25 * templateUnit + 0.20 * agreement +
    0.15 * clamp(regularity, 0, 1) + 0.15 * pulsatilityUnit,
    0, 1
  );
  const label = score >= 0.75 ? 'GOOD' : score >= 0.50 ? 'FAIR' : 'POOR';
  const warnings = [];
  if (missingFraction > 0) warnings.push(`${(missingFraction * 100).toFixed(3)}% sample indices missing/interpolated`);
  if (clippedFraction > 0.001) warnings.push('Possible ADC saturation');
  if (zeroFraction > 0.01) warnings.push('More than 1% of samples are zero/negative');
  if (!Number.isFinite(template.medianCorrelation)) warnings.push('Insufficient stable beats for template correlation');
  if (peaks.length < 5) warnings.push('Too few detected pulses for robust quality assessment');
  if (agreement < 0.5) warnings.push('Beat detectors have weak event-level agreement');
  warnings.push('Composite SQI is an unvalidated engineering heuristic');
  return {
    score, label, integrity,
    templateCorrelation: template.medianCorrelation,
    templateCount: template.templateCount,
    detectorAgreement: agreement,
    intervalRegularity: regularity,
    acDcProxyPercent: amplitude.acDcProxyPercent,
    medianPulseAc: amplitude.medianPulseAc,
    medianDc: amplitude.medianDc,
    zeroFraction, clippedFraction, flatFraction, warnings
  };
}

function ratioOfRatios(red, ir, redPeaks, irFilteredOriented, irPeaks, fs, contactStatus = 'GOOD') {
  const base = {
    ratio: null, ratioMad: null, validBeats: 0, acceptedBeats: 0,
    redAcDcProxyPercent: null, irAcDcProxyPercent: null,
    channelAgreement: null, spo2Percent: null,
    qualityEligible: false, gateChecks: {}, status: 'insufficient_beats'
  };
  if (contactStatus === 'CONTACT_LOST') return { ...base, status: 'contact_lost' };
  if (contactStatus === 'RED_CHANNEL_WEAK') return { ...base, status: 'red_channel_weak' };
  if (contactStatus === 'IR_CHANNEL_WEAK') return { ...base, status: 'ir_channel_weak' };
  if (contactStatus !== 'GOOD') return { ...base, status: 'contact_not_confirmed' };
  if (red.length !== ir.length || red.length < fs * 8 || irPeaks.length < 4 || redPeaks.length < 4) {
    return { ...base, status: 'insufficient_beats' };
  }

  const redDcMedian = median(red);
  const irDcMedian = median(ir);
  const redClipped = red.filter(v => v >= 262141).length / red.length;
  const irClipped = ir.filter(v => v >= 262141).length / ir.length;
  const redFlat = red.slice(1).filter((v, i) => v === red[i]).length / Math.max(1, red.length - 1);
  const irFlat = ir.slice(1).filter((v, i) => v === ir[i]).length / Math.max(1, ir.length - 1);
  const redLowThreshold = Math.max(5000, redDcMedian * 0.20);
  const irLowThreshold = Math.max(5000, irDcMedian * 0.20);
  const redLowReturnFraction = red.filter(v => v < redLowThreshold).length / red.length;
  const irLowReturnFraction = ir.filter(v => v < irLowThreshold).length / ir.length;
  const redDcRelativeMad = redDcMedian > 0 ? mad(red, redDcMedian) / redDcMedian : Infinity;
  const irDcRelativeMad = irDcMedian > 0 ? mad(ir, irDcMedian) / irDcMedian : Infinity;
  const channelAgreement = matchPeakEvents(redPeaks, irPeaks, fs, 0.20);

  // Conservative engineering checks. These are deliberately not described as
  // clinical pulse-oximeter acceptance limits. They catch sustained low-return
  // segments that can be hidden by a whole-window median (e.g. a sensor removed
  // for the final seconds of a recording).
  const gateDiagnostics = {
    redDcMedian,
    irDcMedian,
    redLowReturnFraction,
    irLowReturnFraction,
    redDcRelativeMad,
    irDcRelativeMad,
    redClippedFraction: redClipped,
    irClippedFraction: irClipped,
    redFlatFraction: redFlat,
    irFlatFraction: irFlat
  };
  const gateChecks = {
    redDcOk: Number.isFinite(redDcMedian) && redDcMedian >= 5000,
    irDcOk: Number.isFinite(irDcMedian) && irDcMedian >= 5000,
    redLowReturnFractionOk: redLowReturnFraction <= 0.02,
    irLowReturnFractionOk: irLowReturnFraction <= 0.02,
    redDcStable: redDcRelativeMad <= 0.15,
    irDcStable: irDcRelativeMad <= 0.15,
    redNotClipped: redClipped <= 0.001,
    irNotClipped: irClipped <= 0.001,
    redNotFlat: redFlat <= 0.10,
    irNotFlat: irFlat <= 0.10,
    crossChannelBeatAgreement: channelAgreement.f1Concordance >= 0.60,
    enoughMatchedBeats: channelAgreement.matchedEvents >= 5
  };
  if (!gateChecks.redDcOk) return { ...base, ...gateDiagnostics, gateChecks, channelAgreement: channelAgreement.f1Concordance, status: 'red_optical_return_too_low' };
  if (!gateChecks.irDcOk) return { ...base, ...gateDiagnostics, gateChecks, channelAgreement: channelAgreement.f1Concordance, status: 'ir_optical_return_too_low' };
  if (!gateChecks.redLowReturnFractionOk || !gateChecks.irLowReturnFractionOk) return { ...base, ...gateDiagnostics, gateChecks, channelAgreement: channelAgreement.f1Concordance, status: 'optical_contact_instability' };
  if (!gateChecks.redDcStable || !gateChecks.irDcStable) return { ...base, ...gateDiagnostics, gateChecks, channelAgreement: channelAgreement.f1Concordance, status: 'unstable_optical_baseline' };
  if (!gateChecks.redNotClipped || !gateChecks.irNotClipped) return { ...base, ...gateDiagnostics, gateChecks, channelAgreement: channelAgreement.f1Concordance, status: 'possible_adc_saturation' };
  if (!gateChecks.redNotFlat || !gateChecks.irNotFlat) return { ...base, ...gateDiagnostics, gateChecks, channelAgreement: channelAgreement.f1Concordance, status: 'flat_or_stale_channel' };
  if (!gateChecks.crossChannelBeatAgreement || !gateChecks.enoughMatchedBeats) {
    return { ...base, ...gateDiagnostics, gateChecks, channelAgreement: channelAgreement.f1Concordance, status: 'red_ir_pulse_mismatch' };
  }

  const troughs = findPeaks(irFilteredOriented.map(v => -v), {
    distance: Math.max(1, Math.round(0.30 * fs)),
    prominence: Math.max(0.08 * std(irFilteredOriented), 1e-8)
  }).peaks;
  const rows = [];
  for (let k = 1; k < troughs.length; k++) {
    const left = troughs[k - 1], right = troughs[k];
    if (right - left < Math.round(0.30 * fs)) continue;
    const irInside = irPeaks.filter(p => p > left && p < right);
    if (!irInside.length) continue;
    const irPeak = irInside.reduce((best, p) => irFilteredOriented[p] > irFilteredOriented[best] ? p : best, irInside[0]);
    const redMatches = redPeaks.filter(p => Math.abs(p - irPeak) <= Math.round(0.20 * fs));
    if (!redMatches.length) continue;

    const lo = left + Math.max(1, Math.trunc(0.10 * (right - left)));
    const hi = right - Math.max(1, Math.trunc(0.10 * (right - left)));
    if (hi <= lo) continue;
    let redAc = -1, irAc = -1, redDc = NaN, irDc = NaN;
    for (let i = lo; i < hi; i++) {
      const f = (i - left) / (right - left);
      const rBase = red[left] + f * (red[right] - red[left]);
      const iBase = ir[left] + f * (ir[right] - ir[left]);
      const rd = Math.abs(red[i] - rBase);
      const id = Math.abs(ir[i] - iBase);
      if (rd > redAc) { redAc = rd; redDc = rBase; }
      if (id > irAc) { irAc = id; irDc = iBase; }
    }
    if (Math.min(redDc, irDc, redAc, irAc) <= 0) continue;
    const redNorm = redAc / redDc;
    const irNorm = irAc / irDc;
    // These are broad engineering plausibility gates, not clinical cutoffs.
    if (redNorm < 0.0002 || redNorm > 0.10 || irNorm < 0.0002 || irNorm > 0.10) continue;
    const ratio = redNorm / irNorm;
    if (Number.isFinite(ratio) && ratio > 0.10 && ratio < 10) {
      rows.push({ peakIndex: irPeak, ratio, redAcDc: redNorm, irAcDc: irNorm });
    }
  }

  if (rows.length < 5) {
    return { ...base, ...gateDiagnostics, validBeats: rows.length, gateChecks, channelAgreement: channelAgreement.f1Concordance, status: 'too_few_quality_gated_beats' };
  }
  const ratios = rows.map(row => row.ratio);
  const center = median(ratios);
  const spread = mad(ratios, center);
  const tolerance = Math.max(3 * spread, 0.25 * Math.abs(center), 1e-6);
  const acceptedRows = rows.filter(row => Math.abs(row.ratio - center) <= tolerance);
  const acceptedFraction = acceptedRows.length / rows.length;
  const relativeMad = Number.isFinite(spread) && center > 0 ? spread / center : Infinity;
  gateChecks.acceptedBeatFraction = acceptedFraction >= 0.70;
  gateChecks.ratioStable = relativeMad <= 0.25;
  if (!gateChecks.acceptedBeatFraction) {
    return { ...base, ...gateDiagnostics, validBeats: rows.length, acceptedBeats: acceptedRows.length,
      ratioMad: spread, channelAgreement: channelAgreement.f1Concordance, gateChecks,
      status: 'too_many_ratio_outliers' };
  }
  if (!gateChecks.ratioStable) {
    return { ...base, ...gateDiagnostics, validBeats: rows.length, acceptedBeats: acceptedRows.length,
      ratioMad: spread, channelAgreement: channelAgreement.f1Concordance, gateChecks,
      status: 'ratio_not_stable' };
  }

  return {
    ...gateDiagnostics,
    ratio: median(acceptedRows.map(row => row.ratio)),
    ratioMad: spread,
    validBeats: rows.length,
    acceptedBeats: acceptedRows.length,
    redAcDcProxyPercent: median(acceptedRows.map(row => 100 * row.redAcDc)),
    irAcDcProxyPercent: median(acceptedRows.map(row => 100 * row.irAcDc)),
    channelAgreement: channelAgreement.f1Concordance,
    spo2Percent: null,
    qualityEligible: true,
    gateChecks,
    status: 'ratio_quality_eligible_uncalibrated'
  };
}

function interpolateLinear(times, values, targetTimes) {
  const output = [];
  let j = 0;
  for (const t of targetTimes) {
    while (j < times.length - 2 && times[j + 1] < t) j++;
    const span = times[j + 1] - times[j];
    const fraction = span > 0 ? (t - times[j]) / span : 0;
    output.push(values[j] + fraction * (values[j + 1] - values[j]));
  }
  return output;
}

function welchPeakConcentration(signal, fs, bandLow = 0.1, bandHigh = 0.6) {
  const n = Math.min(signal.length, Math.round(60 * fs));
  if (n < 20) return null;
  const step = Math.max(1, Math.floor(n / 2));
  const bins = Math.floor(n / 2) + 1;
  const power = new Array(bins).fill(0);
  let segments = 0;
  for (let start = 0; start + n <= signal.length; start += step) {
    const seg = signal.slice(start, start + n);
    const m = mean(seg);
    const windowed = seg.map((v, i) => (v - m) * (0.5 - 0.5 * Math.cos(TWO_PI * i / n)));
    for (let k = 0; k < bins; k++) {
      let re = 0, im = 0;
      for (let i = 0; i < n; i++) {
        const angle = TWO_PI * k * i / n;
        re += windowed[i] * Math.cos(angle);
        im -= windowed[i] * Math.sin(angle);
      }
      let p = (re * re + im * im) / (fs * windowed.reduce((s, v) => s + v * v, 0));
      if (k > 0 && k < bins - 1) p *= 2;
      power[k] += p;
    }
    segments++;
  }
  if (!segments) return null;
  for (let k = 0; k < power.length; k++) power[k] /= segments;
  const rows = [];
  for (let k = 0; k < bins; k++) {
    const f = k * fs / n;
    if (f >= bandLow && f <= bandHigh) rows.push({ f, p: power[k] });
  }
  if (!rows.length) return null;
  let best = rows[0];
  for (const row of rows) if (row.p > best.p) best = row;
  const total = trapezoid(rows.map(r => r.p), rows.map(r => r.f));
  const halfWidth = Math.max(0.03, 1.5 * fs / signal.length);
  const near = rows.filter(r => Math.abs(r.f - best.f) <= halfWidth);
  const nearPower = near.length > 1 ? trapezoid(near.map(r => r.p), near.map(r => r.f))
    : best.p * (rows.length > 1 ? rows[1].f - rows[0].f : 1);
  const concentration = clamp(nearPower / Math.max(total, 1e-15), 0, 1);
  const edgeMargin = Math.max(0.025, 1.25 * fs / signal.length);
  const edgePeak = best.f - bandLow <= edgeMargin || bandHigh - best.f <= edgeMargin;
  let status = 'research_estimate', rrBpm = best.f * 60;
  if (edgePeak) { status = 'peak_at_resp_band_edge_review'; rrBpm = null; }
  else if (concentration < 0.20) { status = 'weak_resp_peak'; rrBpm = null; }
  return { rrBpm, candidateRrBpm: best.f * 60, quality: concentration, status, dominantHz: best.f, edgePeak };
}

function estimateRespiratoryRate(raw, orientedFiltered, peaks, fs) {
  if (peaks.length < 10) return { consensusRrBpm: null, status: 'insufficient_detected_pulses', methods: {} };
  const troughs = findPeaks(orientedFiltered.map(v => -v), {
    distance: Math.max(1, Math.round(0.30 * fs)),
    prominence: Math.max(0.08 * std(orientedFiltered), 1e-8)
  }).peaks;
  const features = [];
  for (let i = 1; i < troughs.length; i++) {
    const left = troughs[i - 1], right = troughs[i];
    if (right - left < Math.round(0.30 * fs)) continue;
    const inside = peaks.filter(p => p > left && p < right);
    if (!inside.length) continue;
    const peak = inside.reduce((best, p) => orientedFiltered[p] > orientedFiltered[best] ? p : best, inside[0]);
    const fraction = (peak - left) / (right - left);
    const dc = raw[left] + fraction * (raw[right] - raw[left]);
    const amp = Math.abs(raw[peak] - dc);
    const ibi = (right - left) / fs;
    if (dc <= 0 || ibi <= 0) continue;
    features.push({ time: peak / fs, riav: amp / Math.max(Math.abs(dc), 1e-12), riiv: dc, rifv: 1 / ibi });
  }
  if (features.length < 20) return { consensusRrBpm: null, status: 'insufficient_usable_pulses', methods: {}, featureCount: features.length };
  const times = features.map(f => f.time);
  if (Math.max(...times) - Math.min(...times) < 30) return { consensusRrBpm: null, status: 'insufficient_duration', methods: {}, featureCount: features.length };
  const start = times[0], end = times[times.length - 1];
  const uniformTimes = [];
  for (let t = start; t < end; t += 0.25) uniformTimes.push(t);
  if (uniformTimes.length < 80) return { consensusRrBpm: null, status: 'too_short', methods: {}, featureCount: features.length };
  const methods = {};
  for (const name of ['RIAV', 'RIIV', 'RIFV']) {
    const key = name.toLowerCase();
    let series = interpolateLinear(times, features.map(f => f[key]), uniformTimes);
    series = linearDetrend(series);
    const filtered = sosFiltFilt(series, RESP_SOS, 18);
    const estimate = welchPeakConcentration(filtered, 4.0, 0.10, 0.60);
    methods[name] = estimate || { rrBpm: null, candidateRrBpm: null, quality: 0, status: 'no_spectral_estimate' };
  }
  const estimates = Object.values(methods).filter(m => Number.isFinite(m.rrBpm) && m.quality >= 0.20).map(m => m.rrBpm);
  let consensusRrBpm = null, status = 'no_confident_resp_estimate';
  if (estimates.length >= 2 && Math.max(...estimates) - Math.min(...estimates) <= 5) {
    consensusRrBpm = median(estimates); status = 'exploratory_consensus_candidate_not_validated';
  } else if (estimates.length >= 2) status = 'methods_disagree_review_signal';
  else if (estimates.length === 1) status = 'single_method_only_no_consensus';
  return { consensusRrBpm, status, methods, featureCount: features.length };
}

export function analyzePpgWindow(redRaw, irRaw, fs = SAMPLE_RATE_SUPPORTED, options = {}) {
  if (!SAMPLE_RATES_SUPPORTED.includes(fs)) throw new Error('PulseFrame PPG processing supports 100 Hz live and 25 Hz compact-archive samples.');
  if (redRaw.length !== irRaw.length) throw new Error('RED and IR windows must have equal sample counts.');
  if (redRaw.length < fs * 8) throw new Error('At least 8 seconds of PPG data are required for an HR analysis window.');
  const red = Array.from(redRaw, Number);
  const ir = Array.from(irRaw, Number);
  if (![...red, ...ir].every(Number.isFinite)) throw new Error('PPG window contains non-finite samples.');

  const irResult = detectAll(ir, fs);
  const redResult = detectAll(red, fs);
  const detectors = irResult.detectors;
  const consensus = detectorHrConsensus(detectors, CONSENSUS_TOLERANCE_BPM);
  const pairs = pairwiseAgreement(detectors, fs);
  const agreeing = consensus.agreeingMethods || [];
  const relevant = pairs.filter(p => agreeing.includes(p.first) && agreeing.includes(p.second));
  const eventAgreement = relevant.length ? mean(relevant.map(p => p.f1Concordance)) : 0;
  let consensusStatus = consensus.status;
  let recommendedHr = null;
  if (consensus.hrBpm === null) {
    consensusStatus = consensus.status;
  } else if (eventAgreement < 0.50) {
    consensusStatus = 'hr_values_agree_but_beat_events_disagree';
  } else {
    recommendedHr = consensus.hrBpm;
  }

  const selectedName = selectDetector(detectors, consensus);
  const selected = detectors[selectedName];
  const selectedPeaks = selected.peaks;
  const redConsensus = detectorHrConsensus(redResult.detectors, CONSENSUS_TOLERANCE_BPM);
  const redSelectedName = selectDetector(redResult.detectors, redConsensus);
  const redSelectedPeaks = redResult.detectors[redSelectedName].peaks;
  const quality = computeQuality(ir, irResult.filtered, fs, selectedPeaks,
    selected.regularity, irResult.polarity, options.missingFraction || 0, eventAgreement);
  const oriented = irResult.filtered.map(v => v * irResult.polarity);
  const ratio = ratioOfRatios(red, ir, redSelectedPeaks, oriented, selectedPeaks, fs, options.contactStatus || 'GOOD');

  const hrFiltered = bandpassPpg(ir, 'hr', fs);
  return {
    ready: true,
    hr: quality.label === 'POOR' ? null : recommendedHr,
    candidateHr: recommendedHr,
    hrRounded: quality.label !== 'POOR' && Number.isFinite(recommendedHr) ? Math.round(recommendedHr) : null,
    quality: quality.label,
    qualityScore: quality.score,
    qualityComponents: quality,
    eventAgreement,
    consensusStatus,
    agreeingMethods: agreeing,
    detectorHr: Object.fromEntries(Object.entries(detectors).map(([name, r]) => [name, r.hrBpm])),
    detectorEventAgreement: pairs,
    selectedDetector: selectedName,
    polarity: irResult.polarity,
    periodicity: eventAgreement,
    redMorphology: redResult.filtered,
    irMorphology: irResult.filtered,
    irHrFiltered: hrFiltered,
    irOrientedMorphology: oriented,
    peaks: selectedPeaks,
    ibiSeconds: selected.ibiSeconds,
    acDcProxyPercent: quality.acDcProxyPercent,
    ratioOfRatios: ratio.ratio,
    ratioOfRatiosMad: ratio.ratioMad,
    redAcDcProxyPercent: ratio.redAcDcProxyPercent,
    irAcDcProxyPercent: ratio.irAcDcProxyPercent,
    spo2Percent: null,
    spo2Status: ratio.status,
    spo2QualityEligible: ratio.qualityEligible,
    spo2GateChecks: ratio.gateChecks,
    spo2GateDiagnostics: {
      redDcMedian: ratio.redDcMedian ?? null,
      irDcMedian: ratio.irDcMedian ?? null,
      redLowReturnFraction: ratio.redLowReturnFraction ?? null,
      irLowReturnFraction: ratio.irLowReturnFraction ?? null,
      redDcRelativeMad: ratio.redDcRelativeMad ?? null,
      irDcRelativeMad: ratio.irDcRelativeMad ?? null,
      redClippedFraction: ratio.redClippedFraction ?? null,
      irClippedFraction: ratio.irClippedFraction ?? null
    },
    ratioValidBeats: ratio.validBeats,
    ratioAcceptedBeats: ratio.acceptedBeats,
    ratioChannelAgreement: ratio.channelAgreement,
    respiratory: options.includeRespiration
      ? estimateRespiratoryRate(ir, oriented, selectedPeaks, fs)
      : { consensusRrBpm: null, status: 'not_updated', methods: {} }
  };
}

class Biquad {
  constructor(type, cutoffHz, sampleRate, q = Math.SQRT1_2) {
    const omega = TWO_PI * cutoffHz / sampleRate;
    const cosine = Math.cos(omega), sine = Math.sin(omega), alpha = sine / (2 * q);
    let b0, b1, b2;
    const a0 = 1 + alpha, a1 = -2 * cosine, a2 = 1 - alpha;
    if (type === 'highpass') {
      b0 = (1 + cosine) / 2; b1 = -(1 + cosine); b2 = (1 + cosine) / 2;
    } else {
      b0 = (1 - cosine) / 2; b1 = 1 - cosine; b2 = (1 - cosine) / 2;
    }
    this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0;
    this.a1 = a1 / a0; this.a2 = a2 / a0;
    this.x1 = 0; this.x2 = 0; this.y1 = 0; this.y2 = 0;
  }
  process(x) {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y;
    return y;
  }
}

export class PpgProcessor {
  constructor(sampleRate = SAMPLE_RATE_SUPPORTED) {
    if (!SAMPLE_RATES_SUPPORTED.includes(sampleRate)) throw new Error('PpgProcessor supports 100 Hz live and 25 Hz compact-archive samples.');
    this.fs = sampleRate;
    this.windowSize = sampleRate * 12;
    this.historySize = sampleRate * 60;
    this.estimateEvery = sampleRate * 2;
    this.respirationEvery = sampleRate * 10;
    this.reset();
  }

  reset() {
    this.redDisplayFilter = [new Biquad('highpass', 0.5, this.fs), new Biquad('lowpass', 8.0, this.fs)];
    this.irDisplayFilter = [new Biquad('highpass', 0.5, this.fs), new Biquad('lowpass', 8.0, this.fs)];
    this.redRaw = [];
    this.irRaw = [];
    this.redFilteredDisplay = [];
    this.irFilteredDisplay = [];
    this.sampleIndices = [];
    this.samplesSinceEstimate = 0;
    this.lastRespirationAt = 0;
    this.lastMetric = { hr: null, quality: 'WARMING UP', qualityScore: null,
      consensusStatus: 'warming_up', acDcProxyPercent: null, ratioOfRatios: null,
      respiratoryRate: null, respiratoryStatus: 'waiting_for_30s_of_data' };
    this.respirationFeatureBuffer = [];
  }

  push(red, ir, sampleIndex = null, contactStatus = 'GOOD') {
    const redValue = Number(red), irValue = Number(ir);
    if (!Number.isFinite(redValue) || !Number.isFinite(irValue)) throw new Error('Non-finite PPG sample received.');
    const redFiltered = this.redDisplayFilter[1].process(this.redDisplayFilter[0].process(redValue));
    const irFiltered = this.irDisplayFilter[1].process(this.irDisplayFilter[0].process(irValue));
    this.redRaw.push(redValue); this.irRaw.push(irValue);
    this.redFilteredDisplay.push(redFiltered); this.irFilteredDisplay.push(irFiltered);
    this.sampleIndices.push(sampleIndex);
    if (this.redRaw.length > this.historySize) {
      this.redRaw.shift(); this.irRaw.shift(); this.redFilteredDisplay.shift(); this.irFilteredDisplay.shift(); this.sampleIndices.shift();
    }
    this.samplesSinceEstimate++;
    let metric = null;
    if (this.samplesSinceEstimate >= this.estimateEvery) {
      this.samplesSinceEstimate = 0;
      const start = Math.max(0, this.redRaw.length - this.windowSize);
      const r = this.redRaw.slice(start), i = this.irRaw.slice(start);
      if (i.length >= this.fs * 8) {
        const latestSampleIndex = this.sampleIndices[this.sampleIndices.length - 1] ?? (this.redRaw.length - 1);
        const includeRespiration = this.redRaw.length >= this.fs * 30 &&
          (latestSampleIndex - this.lastRespirationAt >= this.respirationEvery);
        const analysis = analyzePpgWindow(r, i, this.fs, { contactStatus });
        if (includeRespiration) {
          // Respiratory modulation needs a much longer history than HR.
          // Re-run the ensemble on the retained 30-60 s history only every 10 s.
          const respAnalysis = analyzePpgWindow(this.redRaw, this.irRaw, this.fs, { includeRespiration: true });
          this.lastRespirationAt = latestSampleIndex;
          this.lastMetric.respiratoryRate = respAnalysis.respiratory.consensusRrBpm;
          this.lastMetric.respiratoryStatus = respAnalysis.respiratory.status;
          this.lastMetric.respiratoryMethods = respAnalysis.respiratory.methods;
        }
        metric = {
          hr: analysis.hrRounded,
          candidateHr: analysis.candidateHr,
          periodicity: analysis.periodicity,
          quality: analysis.quality,
          qualityScore: analysis.qualityScore,
          consensusStatus: analysis.consensusStatus,
          agreeingMethods: analysis.agreeingMethods,
          detectorHr: analysis.detectorHr,
          eventAgreement: analysis.eventAgreement,
          selectedDetector: analysis.selectedDetector,
          acDcProxyPercent: Number.isFinite(analysis.acDcProxyPercent) ? analysis.acDcProxyPercent : null,
          ratioOfRatios: analysis.ratioOfRatios,
          ratioOfRatiosMad: analysis.ratioOfRatiosMad,
          redAcDcProxyPercent: analysis.redAcDcProxyPercent,
          irAcDcProxyPercent: analysis.irAcDcProxyPercent,
          spo2Percent: null,
          spo2Status: analysis.spo2Status,
          spo2QualityEligible: analysis.spo2QualityEligible,
          spo2GateChecks: analysis.spo2GateChecks,
          spo2GateDiagnostics: analysis.spo2GateDiagnostics,
          ratioValidBeats: analysis.ratioValidBeats,
          ratioAcceptedBeats: analysis.ratioAcceptedBeats,
          ratioChannelAgreement: analysis.ratioChannelAgreement,
          respiratoryRate: this.lastMetric.respiratoryRate,
          respiratoryStatus: this.lastMetric.respiratoryStatus,
          respiratoryMethods: this.lastMetric.respiratoryMethods || {},
          elapsedSamples: this.sampleIndices.length,
          analysisWindowSeconds: i.length / this.fs
        };
        this.lastMetric = metric;
      }
    }
    return { redFiltered, irFiltered, metric };
  }
}
