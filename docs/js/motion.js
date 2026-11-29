/**
 * PulseFrame M3.0.4 motion feature processor.
 *
 * IMU input: 25 Hz; acceleration in milli-g and gyroscope in deg/s.
 *
 * Baseline strategy:
 * - Pilot fallback is tuned for the current nose-mounted prototype using
 *   Session 34 resting data; session-specific calibration remains preferred.
 * - A 5 s stationary calibration is attempted at the start of every session.
 * - The first 5 s must be stationary; start the activity after the baseline is
 *   accepted or rejected.
 * - Calibration checks both p90 motion magnitude and block-to-block MAD.
 *   Clearly active head-movement/walking baselines are rejected.
 *
 * This remains an experimental engineering classifier, not a validated
 * activity-recognition or clinical motion-artifact algorithm.
 */

const DEFAULT_FS = 25;
const MAX_WINDOW_SECONDS = 4;
const CALIBRATION_SECONDS = 5;
const CALIBRATION_BLOCK_SECONDS = 1;
const MIN_WINDOW_SAMPLES = 50;
const CALIBRATION_MAX_ACCEL_P90_MG = 20.0;
const CALIBRATION_MAX_GYRO_P90_DPS = 2.2;
const CALIBRATION_MAX_ACCEL_MAD_MG = 3.0;
const CALIBRATION_MAX_GYRO_MAD_DPS = 0.25;

export const MOTION_CALIBRATION_CONFIG = Object.freeze({
  calibrationSeconds: CALIBRATION_SECONDS,
  maxAccelP90Mg: CALIBRATION_MAX_ACCEL_P90_MG,
  maxGyroP90Dps: CALIBRATION_MAX_GYRO_P90_DPS,
  maxAccelMadMg: CALIBRATION_MAX_ACCEL_MAD_MG,
  maxGyroMadDps: CALIBRATION_MAX_GYRO_MAD_DPS,
  adaptiveMadMultiplier: 5,
  globalFallbackAccelLimitMg: 20.0,
  globalFallbackGyroLimitDps: 2.0
});

// Prototype-specific global fallback seeded from the latest nose-rest pilot session.
export const GLOBAL_MOTION_BASELINE = Object.freeze({
  source: 'Phase-3 pilot setup: nose resting Session 34; fallback is prototype-specific, not a population norm',
  accelDynamicRmsP95Mg: 20.0,
  gyroDynamicRmsP95Dps: 2.0,
  stationaryAccelLimitMg: 20.0,
  stationaryGyroLimitDps: 2.0
});

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function mean(values) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}

function variance(values) {
  if (!values.length) return 0;
  const center = mean(values);
  return mean(values.map(value => (value - center) ** 2));
}

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function percentile(values, q) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const position = (sorted.length - 1) * q;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

function medianAbsoluteDeviation(values) {
  const center = median(values);
  return median(values.map(value => Math.abs(value - center)));
}

function windowDynamicRms(rows) {
  const axes = ['axMg', 'ayMg', 'azMg', 'gxDps', 'gyDps', 'gzDps'];
  const columns = Object.fromEntries(axes.map(axis => [axis, rows.map(row => row[axis])]));
  const accel = Math.sqrt(
    variance(columns.axMg) + variance(columns.ayMg) + variance(columns.azMg)
  );
  const gyro = Math.sqrt(
    variance(columns.gxDps) + variance(columns.gyDps) + variance(columns.gzDps)
  );
  return { accelDynamicRmsMg: accel, gyroDynamicRmsDps: gyro };
}

function autocorrelationPeak(values, fs) {
  if (values.length < fs * 3) return { periodicity: null, frequencyHz: null };

  const centered = values.map(value => value - mean(values));
  const minLag = Math.max(1, Math.floor(fs / 3.0));
  const maxLag = Math.min(centered.length - 3, Math.ceil(fs / 0.7));
  let best = { periodicity: -1, frequencyHz: null };

  for (let lag = minLag; lag <= maxLag; lag++) {
    let numerator = 0;
    let leftEnergy = 0;
    let rightEnergy = 0;
    for (let i = 0; i < centered.length - lag; i++) {
      const a = centered[i];
      const b = centered[i + lag];
      numerator += a * b;
      leftEnergy += a * a;
      rightEnergy += b * b;
    }
    const norm = Math.sqrt(leftEnergy * rightEnergy);
    const correlation = norm > 1e-9 ? numerator / norm : 0;
    if (correlation > best.periodicity) {
      best = { periodicity: correlation, frequencyHz: fs / lag };
    }
  }

  return {
    periodicity: clamp(best.periodicity, 0, 1),
    frequencyHz: best.frequencyHz
  };
}

/** Wait until a future 25 Hz IMU sample should have arrived before matching PPG. */
export function hasFutureMotionBracket(targetElapsedMs, latestImuElapsedMs, waitMs = 22, force = false) {
  if (force) return true;
  return Number.isFinite(targetElapsedMs) && Number.isFinite(latestImuElapsedMs)
    && latestImuElapsedMs >= targetElapsedMs + waitMs;
}

/** Normalize v1's one-sample notification and future batch envelopes. */
export function normalizeImuPayload(payload) {
  if (Array.isArray(payload?.samples)) return payload.samples;
  if (payload && Number.isFinite(payload.elapsedMs)) return [payload];
  return [];
}

/** Return the closest timestamped motion feature, within a bounded tolerance. */
export function associateNearestMotionSample(targetElapsedMs, history, maxDeltaMs = 65) {
  if (!Number.isFinite(targetElapsedMs) || !Array.isArray(history) || !history.length) return null;
  let best = null;
  let bestDelta = Infinity;
  for (let i = history.length - 1; i >= 0; i--) {
    const row = history[i];
    const delta = Number(row.elapsedMs) - targetElapsedMs;
    const absolute = Math.abs(delta);
    if (absolute < bestDelta || (absolute === bestDelta && best && row.elapsedMs < best.elapsedMs)) {
      best = row;
      bestDelta = absolute;
    }
    // History is chronological; once we're sufficiently far in the past and
    // moving farther backwards, no earlier row can be closer.
    if (delta < -maxDeltaMs && best) break;
  }
  if (!best || bestDelta > maxDeltaMs) return null;
  return { ...best, timeDeltaMs: best.elapsedMs - targetElapsedMs, absoluteTimeDeltaMs: bestDelta };
}

export class MotionProcessor {
  constructor(sampleRateHz = DEFAULT_FS, options = {}) {
    if (!Number.isFinite(sampleRateHz) || sampleRateHz <= 0) {
      throw new Error('Motion sample rate must be positive.');
    }
    this.fs = sampleRateHz;
    this.maxSamples = Math.ceil(sampleRateHz * MAX_WINDOW_SECONDS);
    this.calibrationSamplesRequired = Math.ceil(sampleRateHz * CALIBRATION_SECONDS);
    this.calibrationBlockSamples = Math.ceil(sampleRateHz * CALIBRATION_BLOCK_SECONDS);
    this.options = options;
    this.reset();
  }

  reset() {
    this.samples = [];
    this.calibrationSamples = [];
    this.lastElapsedMs = null;
    this.baselineStatus = 'CALIBRATING';
    this.baseline = null;
    this.baselineLimits = {
      accelDynamicRmsMg: GLOBAL_MOTION_BASELINE.stationaryAccelLimitMg,
      gyroDynamicRmsDps: GLOBAL_MOTION_BASELINE.stationaryGyroLimitDps
    };
    this.lastMetrics = this._emptyMetrics('CALIBRATING');
  }


  /** Restart the 5 s calibration after a data gap during calibration. */
  restartCalibration() {
    this.reset();
  }

  /** Clear the rolling feature window after a data gap but preserve calibration. */
  resetWindow() {
    this.samples = [];
    this.lastElapsedMs = null;
    this.lastMetrics = this._emptyMetrics(this.baselineStatus === 'CALIBRATING' ? 'CALIBRATING' : 'WARMING_UP');
  }

  _emptyMetrics(state) {
    return {
      state,
      motionScore: null,
      accelDynamicRmsMg: null,
      gyroDynamicRmsDps: null,
      walkingPeriodicity: null,
      walkingFrequencyHz: null,
      sampleCount: 0,
      calibrationProgress: Math.min(1, this.calibrationSamples.length / this.calibrationSamplesRequired),
      baselineStatus: this.baselineStatus,
      baseline: this.baseline ? { ...this.baseline } : null,
      stationaryAccelLimitMg: this.baselineLimits.accelDynamicRmsMg,
      stationaryGyroLimitDps: this.baselineLimits.gyroDynamicRmsDps
    };
  }

  _calibrateBaseline() {
    const blocks = [];
    for (let start = 0; start + this.calibrationBlockSamples <= this.calibrationSamples.length; start += this.calibrationBlockSamples) {
      const block = this.calibrationSamples.slice(start, start + this.calibrationBlockSamples);
      blocks.push(windowDynamicRms(block));
    }
    if (blocks.length < 3) return false;

    const accelValues = blocks.map(row => row.accelDynamicRmsMg);
    const gyroValues = blocks.map(row => row.gyroDynamicRmsDps);
    const accelMedian = median(accelValues);
    const gyroMedian = median(gyroValues);
    const accelMad = medianAbsoluteDeviation(accelValues);
    const gyroMad = medianAbsoluteDeviation(gyroValues);
    const accelP90 = percentile(accelValues, 0.90);
    const gyroP90 = percentile(gyroValues, 0.90);

    // Accept a low-motion baseline using both magnitude and consistency.
    // The pilot nose-rest recordings showed a higher absolute feature floor
    // than the earlier finger-derived fallback, but substantially lower
    // block-to-block MAD than head movement or walking.
    const accepted =
      accelP90 <= CALIBRATION_MAX_ACCEL_P90_MG &&
      gyroP90 <= CALIBRATION_MAX_GYRO_P90_DPS &&
      accelMad <= CALIBRATION_MAX_ACCEL_MAD_MG &&
      gyroMad <= CALIBRATION_MAX_GYRO_MAD_DPS;

    this.baseline = {
      accelMedianMg: accelMedian,
      gyroMedianDps: gyroMedian,
      accelMadMg: accelMad,
      gyroMadDps: gyroMad,
      accelP90Mg: accelP90,
      gyroP90Dps: gyroP90,
      source: accepted ? 'session_stationary_calibration' : 'global_phase3_fallback',
      calibrationMethod: 'five_1s_blocks_median_mad_v2',
      accepted
    };

    if (accepted) {
      this.baselineStatus = 'CALIBRATED';
      this.baselineLimits = {
        // Session-adaptive limits use the measured baseline plus a robust
        // five-MAD margin. Do not impose the global fallback as a floor: that
        // would mask subtle movement for a wearer with a very quiet baseline.
        accelDynamicRmsMg: Math.max(
          GLOBAL_MOTION_BASELINE.stationaryAccelLimitMg,
          accelMedian + Math.max(5 * accelMad, 1.0)
        ),
        gyroDynamicRmsDps: Math.max(
          0.12,
          gyroMedian + Math.max(5 * gyroMad, 0.05)
        )
      };
    } else {
      // Use a more realistic pilot fallback for this mounted prototype.
      // A rejected baseline is still explicitly labelled; these limits do
      // not imply a universal stationary threshold for other users/devices.
      this.baselineStatus = 'BASELINE_REJECTED';
      this.baselineLimits = {
        accelDynamicRmsMg: GLOBAL_MOTION_BASELINE.stationaryAccelLimitMg,
        gyroDynamicRmsDps: GLOBAL_MOTION_BASELINE.stationaryGyroLimitDps
      };
    }
    return true;
  }

  push(sample) {
    const required = ['elapsedMs', 'axMg', 'ayMg', 'azMg', 'gxDps', 'gyDps', 'gzDps'];
    for (const field of required) {
      if (!Number.isFinite(sample?.[field])) throw new Error(`Invalid IMU sample field: ${field}`);
    }
    if (this.lastElapsedMs !== null && sample.elapsedMs <= this.lastElapsedMs) {
      return { ...this.lastMetrics, accepted: false, reason: 'duplicate_or_stale_timestamp' };
    }
    this.lastElapsedMs = sample.elapsedMs;

    const row = {
      elapsedMs: sample.elapsedMs,
      timeSeconds: sample.elapsedMs / 1000,
      axMg: sample.axMg,
      ayMg: sample.ayMg,
      azMg: sample.azMg,
      gxDps: sample.gxDps,
      gyDps: sample.gyDps,
      gzDps: sample.gzDps
    };

    if (this.baselineStatus === 'CALIBRATING') {
      this.calibrationSamples.push(row);
      if (this.calibrationSamples.length >= this.calibrationSamplesRequired) {
        this._calibrateBaseline();
      }
    }

    this.samples.push(row);
    if (this.samples.length > this.maxSamples) this.samples.shift();

    const metrics = this._calculate();
    this.lastMetrics = metrics;
    return { ...metrics, accepted: true };
  }

  _calculate() {
    const n = this.samples.length;
    const calibrationProgress = Math.min(1, this.calibrationSamples.length / this.calibrationSamplesRequired);
    if (this.baselineStatus === 'CALIBRATING') {
      return {
        ...this._emptyMetrics('CALIBRATING'),
        sampleCount: n,
        calibrationProgress
      };
    }
    if (n < this.maxSamples) {
      return {
        ...this._emptyMetrics('WARMING_UP'),
        sampleCount: n,
        calibrationProgress
      };
    }

    const ax = this.samples.map(row => row.axMg);
    const ay = this.samples.map(row => row.ayMg);
    const az = this.samples.map(row => row.azMg);
    const gx = this.samples.map(row => row.gxDps);
    const gy = this.samples.map(row => row.gyDps);
    const gz = this.samples.map(row => row.gzDps);

    const accelDynamicRmsMg = Math.sqrt(variance(ax) + variance(ay) + variance(az));
    const gyroDynamicRmsDps = Math.sqrt(variance(gx) + variance(gy) + variance(gz));
    const accelMagnitude = this.samples.map(row => Math.sqrt(row.axMg ** 2 + row.ayMg ** 2 + row.azMg ** 2));
    const periodicity = autocorrelationPeak(accelMagnitude, this.fs);

    // Score motion relative to this session's own stationary limits. The old
    // absolute 40 mg / 2 deg/s scaling produced near-zero scores for subtle
    // head movement even when it was several times the resting baseline.
    const accelRatio = accelDynamicRmsMg / Math.max(this.baselineLimits.accelDynamicRmsMg, 0.1);
    const gyroRatio = gyroDynamicRmsDps / Math.max(this.baselineLimits.gyroDynamicRmsDps, 0.02);
    const maximumBaselineRatio = Math.max(accelRatio, gyroRatio);
    const motionScore = 100 * clamp((maximumBaselineRatio - 1) / 3, 0, 1);

    let state;
    if (
      accelDynamicRmsMg >= 30 &&
      periodicity.periodicity !== null &&
      periodicity.periodicity >= 0.35 &&
      periodicity.frequencyHz >= 0.7 &&
      periodicity.frequencyHz <= 3.0
    ) {
      state = 'WALKING_LIKE';
    } else if (
      accelDynamicRmsMg <= this.baselineLimits.accelDynamicRmsMg &&
      gyroDynamicRmsDps <= this.baselineLimits.gyroDynamicRmsDps
    ) {
      state = 'STATIONARY';
    } else if (accelDynamicRmsMg >= 15 || gyroDynamicRmsDps >= 3) {
      state = 'GENERAL_MOTION';
    } else {
      state = 'LOW_LEVEL_MOTION';
    }

    return {
      state,
      motionScore,
      accelDynamicRmsMg,
      gyroDynamicRmsDps,
      walkingPeriodicity: periodicity.periodicity,
      walkingFrequencyHz: periodicity.frequencyHz,
      sampleCount: n,
      calibrationProgress,
      baselineStatus: this.baselineStatus,
      baseline: this.baseline ? { ...this.baseline } : null,
      stationaryAccelLimitMg: this.baselineLimits.accelDynamicRmsMg,
      stationaryGyroLimitDps: this.baselineLimits.gyroDynamicRmsDps
    };
  }

  snapshot() {
    return { ...this.lastMetrics };
  }
}

export function decodeMotionUnits(packet) {
  return {
    axMg: packet.axMg,
    ayMg: packet.ayMg,
    azMg: packet.azMg,
    gxDps: packet.gxDpsX10 / 10,
    gyDps: packet.gyDpsX10 / 10,
    gzDps: packet.gzDpsX10 / 10
  };
}
