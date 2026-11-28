/**
 * PulseFrame M3 motion-feature processor.
 *
 * Input IMU packets are sampled at 25 Hz and encoded in:
 *   acceleration: milli-g (mg)
 *   gyroscope: 0.1 degree/second (dps_x10)
 *
 * This is a transparent, rule-based engineering classifier for the Phase 3
 * experiments. It is NOT a validated activity-recognition algorithm and does
 * not automatically invalidate PPG. The purpose is to characterize motion
 * alongside PPG quality before learning thresholds from labeled experiments.
 */

const DEFAULT_FS = 25;
const MAX_WINDOW_SECONDS = 4;
const MIN_WINDOW_SAMPLES = 50;

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function mean(values) {
  if (!values.length) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function rms(values) {
  if (!values.length) return 0;
  return Math.sqrt(mean(values.map(value => value * value)));
}

function variance(values) {
  if (!values.length) return 0;
  const center = mean(values);
  return mean(values.map(value => (value - center) ** 2));
}

function autocorrelationPeak(values, fs) {
  if (values.length < fs * 3) {
    return { periodicity: null, frequencyHz: null };
  }

  const centered = values.map(value => value - mean(values));
  const denominator = centered.reduce((sum, value) => sum + value * value, 0);
  if (denominator <= 1e-9) return { periodicity: 0, frequencyHz: null };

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

/**
 * Normalize the current BLE protocol's one-sample IMU notification and the
 * optional { samples: [...] } envelope used by batch-capable callers.
 * M3.0.0 decoded each 20-byte notification to a single sample object; the app
 * incorrectly treated that object as an array envelope.
 */
export function normalizeImuPayload(payload) {
  if (Array.isArray(payload?.samples)) return payload.samples;
  if (payload && Number.isFinite(payload.elapsedMs)) return [payload];
  return [];
}

export class MotionProcessor {
  constructor(sampleRateHz = DEFAULT_FS) {
    if (!Number.isFinite(sampleRateHz) || sampleRateHz <= 0) {
      throw new Error('Motion sample rate must be positive.');
    }
    this.fs = sampleRateHz;
    this.maxSamples = Math.ceil(sampleRateHz * MAX_WINDOW_SECONDS);
    this.reset();
  }

  reset() {
    this.samples = [];
    this.lastElapsedMs = null;
    this.lastMetrics = {
      state: 'WARMING_UP',
      motionScore: null,
      accelDynamicRmsMg: null,
      gyroDynamicRmsDps: null,
      walkingPeriodicity: null,
      walkingFrequencyHz: null,
      sampleCount: 0
    };
  }

  push(sample) {
    const required = ['elapsedMs', 'axMg', 'ayMg', 'azMg', 'gxDps', 'gyDps', 'gzDps'];
    for (const field of required) {
      if (!Number.isFinite(sample?.[field])) {
        throw new Error(`Invalid IMU sample field: ${field}`);
      }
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
    this.samples.push(row);
    if (this.samples.length > this.maxSamples) this.samples.shift();

    const metrics = this._calculate();
    this.lastMetrics = metrics;
    return { ...metrics, accepted: true };
  }

  _calculate() {
    const n = this.samples.length;
    if (n < MIN_WINDOW_SAMPLES) {
      return {
        state: 'WARMING_UP',
        motionScore: null,
        accelDynamicRmsMg: null,
        gyroDynamicRmsDps: null,
        walkingPeriodicity: null,
        walkingFrequencyHz: null,
        sampleCount: n
      };
    }

    const ax = this.samples.map(row => row.axMg);
    const ay = this.samples.map(row => row.ayMg);
    const az = this.samples.map(row => row.azMg);
    const gx = this.samples.map(row => row.gxDps);
    const gy = this.samples.map(row => row.gyDps);
    const gz = this.samples.map(row => row.gzDps);

    // Per-axis centering removes the approximately constant gravity vector and
    // static gyro bias within this short analysis window. It does not estimate
    // orientation or remove dynamic motion artifacts from the PPG.
    const accelDynamicRmsMg = Math.sqrt(
      variance(ax) + variance(ay) + variance(az)
    );
    const gyroDynamicRmsDps = Math.sqrt(
      variance(gx) + variance(gy) + variance(gz)
    );

    const accelMagnitude = this.samples.map(row =>
      Math.sqrt(row.axMg ** 2 + row.ayMg ** 2 + row.azMg ** 2)
    );
    const periodicity = autocorrelationPeak(accelMagnitude, this.fs);

    const accelComponent = clamp(accelDynamicRmsMg / 250, 0, 1);
    const gyroComponent = clamp(gyroDynamicRmsDps / 120, 0, 1);
    const motionScore = 100 * clamp(
      0.65 * accelComponent + 0.35 * gyroComponent,
      0,
      1
    );

    let state = 'GENERAL_MOTION';
    if (motionScore < 12 && accelDynamicRmsMg < 35 && gyroDynamicRmsDps < 5) {
      state = 'REST_LIKE';
    } else if (
      accelDynamicRmsMg >= 45 &&
      periodicity.periodicity !== null &&
      periodicity.periodicity >= 0.35 &&
      periodicity.frequencyHz >= 0.7 &&
      periodicity.frequencyHz <= 3.0
    ) {
      state = 'WALKING_LIKE';
    } else if (gyroDynamicRmsDps >= 8) {
      state = 'HEAD_MOVEMENT_LIKE';
    }

    return {
      state,
      motionScore,
      accelDynamicRmsMg,
      gyroDynamicRmsDps,
      walkingPeriodicity: periodicity.periodicity,
      walkingFrequencyHz: periodicity.frequencyHz,
      sampleCount: n
    };
  }

  snapshot() {
    return { ...this.lastMetrics };
  }
}

export function decodeMotionUnits(packet) {
  // Kept as a tiny pure helper for tests and non-browser consumers.
  return {
    axMg: packet.axMg,
    ayMg: packet.ayMg,
    azMg: packet.azMg,
    gxDps: packet.gxDpsX10 / 10,
    gyDps: packet.gyDpsX10 / 10,
    gzDps: packet.gzDpsX10 / 10
  };
}
