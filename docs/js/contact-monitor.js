/*
 * PulseFrame optical-contact monitor, M2.5.5.
 *
 * Monitors reflective MAX30102 optical return at the configured sample rate.
 * All thresholds are provisional engineering gates, not medical thresholds.
 */

function median(values) {
  if (!values.length) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

export const CONTACT_STATUS = Object.freeze({
  WARMING_UP: 'WARMING_UP',
  GOOD: 'GOOD',
  CONTACT_SUSPECT: 'CONTACT_SUSPECT',
  CONTACT_LOST: 'CONTACT_LOST',
  RED_CHANNEL_SUSPECT: 'RED_CHANNEL_SUSPECT',
  RED_CHANNEL_WEAK: 'RED_CHANNEL_WEAK',
  IR_CHANNEL_SUSPECT: 'IR_CHANNEL_SUSPECT',
  IR_CHANNEL_WEAK: 'IR_CHANNEL_WEAK',
  DATA_INVALID: 'DATA_INVALID'
});

export class ContactMonitor {
  constructor(sampleRate = 100, options = {}) {
    if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
      throw new Error('ContactMonitor requires a positive sample rate.');
    }
    this.fs = sampleRate;
    this.floor = options.opticalDcFloor ?? 5000;
    this.lowRatio = options.lowRatio ?? 0.20;
    this.recoveryRatio = options.recoveryRatio ?? 0.50;
    this.confirmSamples = Math.max(10, Math.round((options.confirmSeconds ?? 0.25) * sampleRate));
    this.recoverySamples = Math.max(20, Math.round((options.recoverySeconds ?? 1.0) * sampleRate));
    this.weakRecoverySamples = Math.max(10, Math.round((options.weakRecoverySeconds ?? 0.20) * sampleRate));
    this.baselineSamplesRequired = Math.max(50, Math.round((options.baselineSeconds ?? 2.0) * sampleRate));
    this.reset();
  }

  reset() {
    this.status = CONTACT_STATUS.WARMING_UP;
    this.redInitial = [];
    this.irInitial = [];
    this.baselineRed = null;
    this.baselineIr = null;
    this.lowRun = 0;
    this.lowRunStartIndex = null;
    this.redWeakRun = 0;
    this.redWeakStartIndex = null;
    this.irWeakRun = 0;
    this.irWeakStartIndex = null;
    this.recoveryRun = 0;
    this.recoveryRed = [];
    this.recoveryIr = [];
    this.lastSampleIndex = null;
    this.lastResult = this._result(null, null, null);
  }

  _result(sampleIndex, red, ir) {
    const validForHr = [
      CONTACT_STATUS.GOOD,
      CONTACT_STATUS.RED_CHANNEL_SUSPECT,
      CONTACT_STATUS.RED_CHANNEL_WEAK
    ].includes(this.status);
    const validForSpo2 = this.status === CONTACT_STATUS.GOOD;
    let eventStartSampleIndex = null;
    if (this.status === CONTACT_STATUS.CONTACT_LOST) eventStartSampleIndex = this.lowRunStartIndex;
    if (this.status === CONTACT_STATUS.RED_CHANNEL_WEAK) eventStartSampleIndex = this.redWeakStartIndex;
    if (this.status === CONTACT_STATUS.IR_CHANNEL_WEAK) eventStartSampleIndex = this.irWeakStartIndex;
    return {
      status: this.status,
      sampleIndex,
      red,
      ir,
      baselineRed: this.baselineRed,
      baselineIr: this.baselineIr,
      validForHr,
      validForSpo2,
      eventStartSampleIndex,
      reason: this._reason()
    };
  }

  _reason() {
    switch (this.status) {
      case CONTACT_STATUS.WARMING_UP: return 'Establishing initial optical baseline';
      case CONTACT_STATUS.GOOD: return 'Both optical channels have usable return';
      case CONTACT_STATUS.CONTACT_SUSPECT: return 'Both optical channels dropped; confirming contact loss';
      case CONTACT_STATUS.CONTACT_LOST: return 'Both optical channels show a sustained low return; check sensor contact';
      case CONTACT_STATUS.RED_CHANNEL_SUSPECT: return 'RED optical return dipped; confirming channel stability';
      case CONTACT_STATUS.RED_CHANNEL_WEAK: return 'RED optical return is persistently weak; SpO2 ratio is blocked';
      case CONTACT_STATUS.IR_CHANNEL_SUSPECT: return 'IR optical return dipped; HR and SpO2 are temporarily blocked';
      case CONTACT_STATUS.IR_CHANNEL_WEAK: return 'IR optical return is persistently weak; HR and SpO2 are blocked';
      default: return 'Invalid optical sample';
    }
  }

  _clearRuns() {
    this.lowRun = 0;
    this.lowRunStartIndex = null;
    this.redWeakRun = 0;
    this.redWeakStartIndex = null;
    this.irWeakRun = 0;
    this.irWeakStartIndex = null;
  }

  _finishRecovery() {
    // Use the median across the complete stable recovery interval rather than
    // taking a single sample as the new optical baseline.
    this.baselineRed = median(this.recoveryRed);
    this.baselineIr = median(this.recoveryIr);
    this.status = CONTACT_STATUS.GOOD;
    this._clearRuns();
    this.recoveryRun = 0;
    this.recoveryRed = [];
    this.recoveryIr = [];
  }

  push(redValue, irValue, sampleIndex = null) {
    const red = Number(redValue);
    const ir = Number(irValue);
    if (!Number.isFinite(red) || !Number.isFinite(ir) || red < 0 || ir < 0) {
      this.status = CONTACT_STATUS.DATA_INVALID;
      this.lastResult = this._result(sampleIndex, red, ir);
      return this.lastResult;
    }
    this.lastSampleIndex = sampleIndex;

    // Initial baseline: require stable optical return on both channels.
    if (this.baselineRed === null || this.baselineIr === null) {
      const redLow = red < this.floor;
      const irLow = ir < this.floor;
      if (redLow && irLow) {
        if (this.lowRun === 0) this.lowRunStartIndex = sampleIndex;
        this.lowRun++;
        this.status = this.lowRun >= this.confirmSamples
          ? CONTACT_STATUS.CONTACT_LOST : CONTACT_STATUS.CONTACT_SUSPECT;
      } else if (redLow) {
        if (this.redWeakRun === 0) this.redWeakStartIndex = sampleIndex;
        this.redWeakRun++;
        this.status = this.redWeakRun >= this.confirmSamples
          ? CONTACT_STATUS.RED_CHANNEL_WEAK : CONTACT_STATUS.RED_CHANNEL_SUSPECT;
        this.lowRun = 0;
        this.lowRunStartIndex = null;
      } else if (irLow) {
        if (this.irWeakRun === 0) this.irWeakStartIndex = sampleIndex;
        this.irWeakRun++;
        this.status = this.irWeakRun >= this.confirmSamples
          ? CONTACT_STATUS.IR_CHANNEL_WEAK : CONTACT_STATUS.IR_CHANNEL_SUSPECT;
        this.lowRun = 0;
        this.lowRunStartIndex = null;
      } else {
        this._clearRuns();
        this.redInitial.push(red);
        this.irInitial.push(ir);
        if (this.redInitial.length > this.baselineSamplesRequired) {
          this.redInitial.shift();
          this.irInitial.shift();
        }
        if (this.redInitial.length >= this.baselineSamplesRequired) {
          this.baselineRed = median(this.redInitial);
          this.baselineIr = median(this.irInitial);
          this.status = CONTACT_STATUS.GOOD;
        } else {
          this.status = CONTACT_STATUS.WARMING_UP;
        }
      }
      this.lastResult = this._result(sampleIndex, red, ir);
      return this.lastResult;
    }

    const redThreshold = Math.max(this.floor, this.baselineRed * this.lowRatio);
    const irThreshold = Math.max(this.floor, this.baselineIr * this.lowRatio);
    const redWeak = red < redThreshold;
    const irWeak = ir < irThreshold;
    const bothWeak = redWeak && irWeak;

    if (this.status === CONTACT_STATUS.CONTACT_LOST) {
      const redRecovered = red >= Math.max(this.floor * 1.5, this.baselineRed * this.recoveryRatio);
      const irRecovered = ir >= Math.max(this.floor * 1.5, this.baselineIr * this.recoveryRatio);
      if (redRecovered && irRecovered) {
        this.recoveryRun++;
        this.recoveryRed.push(red);
        this.recoveryIr.push(ir);
        if (this.recoveryRun >= this.recoverySamples) this._finishRecovery();
      } else {
        this.recoveryRun = 0;
        this.recoveryRed = [];
        this.recoveryIr = [];
      }
      this.lastResult = this._result(sampleIndex, red, ir);
      return this.lastResult;
    }

    if (bothWeak) {
      if (this.lowRun === 0) this.lowRunStartIndex = sampleIndex;
      this.lowRun++;
      this.redWeakRun = 0;
      this.redWeakStartIndex = null;
      this.irWeakRun = 0;
      this.irWeakStartIndex = null;
      this.status = this.lowRun >= this.confirmSamples
        ? CONTACT_STATUS.CONTACT_LOST : CONTACT_STATUS.CONTACT_SUSPECT;
      this.recoveryRun = 0;
      this.recoveryRed = [];
      this.recoveryIr = [];
      this.lastResult = this._result(sampleIndex, red, ir);
      return this.lastResult;
    }

    this.lowRun = 0;
    this.lowRunStartIndex = null;

    if (redWeak || irWeak) {
      this.recoveryRun = 0;
      this.recoveryRed = [];
      this.recoveryIr = [];
      if (redWeak) {
        if (this.redWeakRun === 0) this.redWeakStartIndex = sampleIndex;
        this.redWeakRun++;
        this.irWeakRun = 0;
        this.irWeakStartIndex = null;
        this.status = this.redWeakRun >= this.confirmSamples
          ? CONTACT_STATUS.RED_CHANNEL_WEAK : CONTACT_STATUS.RED_CHANNEL_SUSPECT;
      } else {
        if (this.irWeakRun === 0) this.irWeakStartIndex = sampleIndex;
        this.irWeakRun++;
        this.redWeakRun = 0;
        this.redWeakStartIndex = null;
        this.status = this.irWeakRun >= this.confirmSamples
          ? CONTACT_STATUS.IR_CHANNEL_WEAK : CONTACT_STATUS.IR_CHANNEL_SUSPECT;
      }
      this.lastResult = this._result(sampleIndex, red, ir);
      return this.lastResult;
    }

    // A weak single channel must recover stably before both-channel features
    // (especially RED/IR ratio-of-ratios) are enabled again.
    if ([
      CONTACT_STATUS.RED_CHANNEL_SUSPECT,
      CONTACT_STATUS.RED_CHANNEL_WEAK,
      CONTACT_STATUS.IR_CHANNEL_SUSPECT,
      CONTACT_STATUS.IR_CHANNEL_WEAK,
      CONTACT_STATUS.CONTACT_SUSPECT
    ].includes(this.status)) {
      const redRecovered = red >= Math.max(this.floor * 1.5, this.baselineRed * this.recoveryRatio);
      const irRecovered = ir >= Math.max(this.floor * 1.5, this.baselineIr * this.recoveryRatio);
      if (redRecovered && irRecovered) {
        this.recoveryRun++;
        this.recoveryRed.push(red);
        this.recoveryIr.push(ir);
        const required = this.status === CONTACT_STATUS.CONTACT_SUSPECT
          ? Math.max(5, Math.round(0.10 * this.fs))
          : this.weakRecoverySamples;
        if (this.recoveryRun >= required) {
          if (this.status === CONTACT_STATUS.CONTACT_SUSPECT) {
            this.status = CONTACT_STATUS.GOOD;
            this._clearRuns();
          } else {
            this.status = CONTACT_STATUS.GOOD;
            this._clearRuns();
          }
          this.recoveryRun = 0;
          this.recoveryRed = [];
          this.recoveryIr = [];
        }
      } else {
        this.recoveryRun = 0;
        this.recoveryRed = [];
        this.recoveryIr = [];
      }
    } else {
      this.status = CONTACT_STATUS.GOOD;
      this._clearRuns();
      this.recoveryRun = 0;
      this.recoveryRed = [];
      this.recoveryIr = [];
    }

    this.lastResult = this._result(sampleIndex, red, ir);
    return this.lastResult;
  }
}
