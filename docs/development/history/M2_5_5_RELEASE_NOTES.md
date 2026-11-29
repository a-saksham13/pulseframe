# PulseFrame M2.5.5 — Optical integrity and ratio quality gating

## Summary

M2.5.5 hardens the BLE web dashboard without changing the BLE packet protocol or ESP32 firmware. The focus is identifying unusable optical contact, preventing invalid windows from contributing to pulse and exploratory RED/IR research outputs, and improving session diagnostics.

## Changes

### Optical contact monitor
- Establishes a two-second per-session RED/IR optical baseline.
- Detects sustained simultaneous low return as contact loss.
- Debounces brief simultaneous drops and single-channel weakness.
- Distinguishes RED-weak from IR-weak conditions.
- Allows the IR-based pulse branch to continue during persistent RED-only weakness while blocking the RED/IR ratio branch.
- Blocks pulse and ratio processing when IR is weak or both channels indicate contact loss.
- Requires stable re-contact before returning to GOOD.
- Records invalid intervals as session signal events and marks raw samples with `contactStatus`, `validForHr` and `validForSpo2`.

The thresholds are provisional engineering values tuned to the MAX30102 module and 100 Hz configuration used in this prototype. They are not clinical limits and may need adjustment for another sensor, frame, placement or optical module.

### RED/IR ratio quality gate
- Calculates the RED/IR ratio-of-ratios only when both channels pass quality checks.
- Adds low-optical-return fraction checks so a short, sustained sensor-removal segment cannot be hidden by a high whole-window median.
- Adds robust DC-stability, clipping/flatness, cross-channel beat-agreement, minimum matched-beat-count, accepted-beat-fraction and ratio-stability checks.
- Stores gate booleans and diagnostic values for historical review.
- Keeps `spo2Percent: null`; no saturation calibration curve is applied.

### Historical comparison
- Session detail includes contact/weak-channel events, invalid sample counts, detector summaries, ratio-gate outcomes and accepted research ratio statistics.
- Location-comparison tooling includes median pulse candidate, reportable pulse-window coverage, experimental SQI, median R, ratio-eligible windows, contact-loss events and pulse-invalid sample counts.
- Invalid sample-index records are counted and recorded as signal events.
- Existing session storage/database schema and BLE protocol were unchanged.

Individual recording names, physiological values and replay outputs have been omitted from this public historical note. They are not required to understand the algorithmic changes and are not distributed with this repository.

## Compatibility

- No change to the XIAO ESP32-C3 firmware was required.
- No change to BLE service UUIDs, characteristics or packet format was required.
- IndexedDB database name and object-store schema were unchanged.
- The service-worker cache version for that development release was `pulseframe-static-v6-m2-5-5`.

## External comparator note

A consumer wearable may be used as a secondary exploratory comparator for pulse or oxygen-saturation observations, but it is not a clinical reference and cannot be used to derive a calibration curve. See [the comparator note](NOISEFIT_COMPARATOR.md) for the historical discussion.

## Scope note

No external-reference observation entry screen was added to PulseFrame. No oxygen-saturation calibration is derived from consumer-wearable readings.
