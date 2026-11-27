const TWO_PI = 2 * Math.PI;

class Biquad {
  constructor(type, cutoffHz, sampleRate, q = Math.SQRT1_2) {
    const omega = TWO_PI * cutoffHz / sampleRate;
    const cosine = Math.cos(omega);
    const sine = Math.sin(omega);
    const alpha = sine / (2 * q);

    let b0, b1, b2;
    const a0 = 1 + alpha;
    const a1 = -2 * cosine;
    const a2 = 1 - alpha;

    if (type === 'highpass') {
      b0 = (1 + cosine) / 2;
      b1 = -(1 + cosine);
      b2 = (1 + cosine) / 2;
    } else if (type === 'lowpass') {
      b0 = (1 - cosine) / 2;
      b1 = 1 - cosine;
      b2 = (1 - cosine) / 2;
    } else {
      throw new Error('Unsupported biquad type');
    }

    this.b0 = b0 / a0;
    this.b1 = b1 / a0;
    this.b2 = b2 / a0;
    this.a1 = a1 / a0;
    this.a2 = a2 / a0;
    this.x1 = 0;
    this.x2 = 0;
    this.y1 = 0;
    this.y2 = 0;
  }

  process(x) {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2
      - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1;
    this.x1 = x;
    this.y2 = this.y1;
    this.y1 = y;
    return y;
  }
}

export class PpgProcessor {
  constructor(sampleRate = 100) {
    this.fs = sampleRate;
    this.redHp = new Biquad('highpass', 0.5, sampleRate);
    this.redLp = new Biquad('lowpass', 4.0, sampleRate);
    this.irHp = new Biquad('highpass', 0.5, sampleRate);
    this.irLp = new Biquad('lowpass', 4.0, sampleRate);
    this.redFiltered = [];
    this.irFiltered = [];
    this.windowSize = sampleRate * 8;
    this.samplesSinceEstimate = 0;
    this.lastEstimate = { hr: null, periodicity: null, quality: 'WARMING UP' };
  }

  reset() {
    this.redHp = new Biquad('highpass', 0.5, this.fs);
    this.redLp = new Biquad('lowpass', 4.0, this.fs);
    this.irHp = new Biquad('highpass', 0.5, this.fs);
    this.irLp = new Biquad('lowpass', 4.0, this.fs);
    this.redFiltered = [];
    this.irFiltered = [];
    this.samplesSinceEstimate = 0;
    this.lastEstimate = { hr: null, periodicity: null, quality: 'WARMING UP' };
  }

  push(red, ir) {
    const redFiltered = this.redLp.process(this.redHp.process(red));
    const irFiltered = this.irLp.process(this.irHp.process(ir));

    this.redFiltered.push(redFiltered);
    this.irFiltered.push(irFiltered);
    if (this.redFiltered.length > this.windowSize) this.redFiltered.shift();
    if (this.irFiltered.length > this.windowSize) this.irFiltered.shift();

    this.samplesSinceEstimate++;
    let updated = false;
    if (this.samplesSinceEstimate >= this.fs) {
      this.samplesSinceEstimate = 0;
      this.lastEstimate = this.estimateHeartRate();
      updated = true;
    }

    return {
      redFiltered,
      irFiltered,
      metric: updated ? this.lastEstimate : null
    };
  }

  estimateHeartRate() {
    const x = this.irFiltered;
    if (x.length < this.fs * 8) {
      return { hr: null, periodicity: null, quality: 'WARMING UP' };
    }

    const mean = x.reduce((sum, value) => sum + value, 0) / x.length;
    const centered = x.map(value => value - mean);
    const rms = Math.sqrt(centered.reduce((sum, value) => sum + value * value, 0) / centered.length);
    if (!Number.isFinite(rms) || rms < 0.01) {
      return { hr: null, periodicity: 0, quality: 'POOR' };
    }

    // Search lags corresponding to approximately 40-200 BPM.
    const minLag = Math.max(1, Math.floor(this.fs * 60 / 200));
    const maxLag = Math.min(Math.floor(this.fs * 60 / 40), Math.floor(centered.length / 2));
    let bestLag = -1;
    let bestCorrelation = -1;

    for (let lag = minLag; lag <= maxLag; lag++) {
      let numerator = 0;
      let energyA = 0;
      let energyB = 0;
      const limit = centered.length - lag;
      for (let i = 0; i < limit; i++) {
        const a = centered[i];
        const b = centered[i + lag];
        numerator += a * b;
        energyA += a * a;
        energyB += b * b;
      }
      const denominator = Math.sqrt(energyA * energyB);
      const correlation = denominator > 0 ? numerator / denominator : 0;
      if (correlation > bestCorrelation) {
        bestCorrelation = correlation;
        bestLag = lag;
      }
    }

    const periodicity = Math.max(0, Math.min(1, bestCorrelation));
    const quality = periodicity >= 0.65 ? 'GOOD'
      : periodicity >= 0.40 ? 'FAIR'
      : 'POOR';
    const hr = bestLag > 0 && periodicity >= 0.40
      ? (60 * this.fs / bestLag)
      : null;

    return {
      hr: hr === null ? null : Math.round(hr),
      periodicity: Number(periodicity.toFixed(3)),
      quality
    };
  }
}
