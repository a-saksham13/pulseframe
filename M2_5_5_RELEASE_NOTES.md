# PulseFrame M2.5.5 — Optical integrity and ratio quality gating

## Summary

M2.5.5 hardens the existing BLE web dashboard without changing the BLE packet protocol or ESP32 firmware. The focus is identifying unusable optical contact, preventing invalid windows from contributing to HR/SpO2 research outputs, and improving session diagnostics and location comparisons.

## Changes

### Optical contact monitor
- Establishes a 2-second per-session RED/IR optical baseline.
- Detects sustained simultaneous low return as contact loss.
- Debounces brief simultaneous drops and single-channel weakness.
- Distinguishes RED-weak from IR-weak conditions.
- Allows the IR-based HR branch to continue during a persistent RED-only weakness; blocks the RED/IR ratio branch.
- Blocks HR and SpO2 ratio processing when IR is weak or both channels indicate contact loss.
- Requires stable re-contact before returning to GOOD.
- Records invalid intervals as session signal events and marks raw samples with `contactStatus`, `validForHr` and `validForSpo2`.

The thresholds are provisional engineering thresholds tuned to the present MAX30102 module and 100 Hz configuration. They are not clinical limits and may need adjustment for a different sensor, frame, location or optical module.

### SpO2 ratio quality gate
- Continues to calculate the RED/IR ratio-of-ratios only when both channels pass quality checks.
- Adds low-optical-return fraction checks so a short but sustained sensor-removal segment cannot be hidden by a high whole-window median.
- Adds robust DC-stability checks, clipping/flatness checks, cross-channel beat agreement, minimum matched-beat count, accepted-beat fraction and ratio stability.
- Stores gate booleans and diagnostic values for historical review.
- Continues to return `spo2Percent: null`; no saturation calibration curve has been applied.

### Historical comparison
- Session detail includes contact/weak-channel events, invalid sample counts, detector summaries, ratio-gate outcomes and accepted research ratio statistics.
- Location comparison includes median candidate HR, reportable HR-window coverage, experimental SQI, median R, ratio-eligible windows, contact-loss events and HR-invalid samples.
- Invalid sample-index records are counted and recorded as signal events.
- Existing session storage/database schema and BLE protocol are unchanged.

## Replay against the supplied recordings

The current user-provided `pulseframe_finger_13.csv` recording contains a deliberate contact-loss segment after the sensor was removed. The monitor identifies:
- first single-channel suspicion at approximately 66.07 s;
- simultaneous contact suspicion at approximately 66.08 s;
- confirmed contact loss at approximately 66.32 s;
- event start sample index 6608 (approximately 66.08 s).

The nose recording `pulseframe_nose_14.csv` remains in GOOD contact state throughout.

The full finger recording fails the SpO2 ratio quality gate because approximately 6.5% of samples have low RED and IR optical return. The stable first 60 seconds of that same finger recording passes the research-ratio gate. The nose recording also passes the ratio quality gate. This means only that an optical ratio can be calculated from those windows; it does not mean SpO2 is calibrated or accurate.

## Compatibility

- No change to the XIAO ESP32-C3 firmware is required.
- No change to the BLE service UUIDs, characteristics or packet format is required.
- IndexedDB database name and object-store schema remain unchanged.
- The service-worker cache version is bumped to `pulseframe-static-v6-m2-5-5`.

## Deployment

Replace the GitHub Pages source files with this release and allow the Pages workflow to deploy. Reopen the HTTPS page in Chrome on Android and reload. The ESP32 firmware can remain as-is.

### External comparator note
- The NoiseFit Endeavour Pro can be used as a secondary consumer-wearable comparator for exploratory HR/SpO2 observations. Its manufacturer documents fit and optical-obstruction-related measurement limitations. It is not a clinical reference, and no SpO2 calibration is derived from its displayed values. See `NOISEFIT_COMPARATOR.md`.

### Scope note
- No external-reference observation entry screen was added to PulseFrame. The NoiseFit Endeavour Pro is documented separately as a secondary consumer comparator; no SpO2 calibration is derived from its readings.
