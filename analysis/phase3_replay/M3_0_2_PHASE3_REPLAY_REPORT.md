# M3.0.2 Phase-3 replay report

The four uploaded IMU CSVs were replayed through the actual JavaScript `MotionProcessor` included in this release. The replay uses each IMU recording independently; it does not retrofit PPG/IMU clock offsets into old sessions because the previous exports did not preserve the M3.0.2 first-PPG-sample sync timestamp.

## Global fallback calibration

- Stationary reference: Session 17 (resting).
- 1-second dynamic-acceleration RMS p95: approximately 3.04 mg.
- 1-second dynamic-gyroscope RMS p95: approximately 0.132 °/s.
- Conservative global fallback stationary limits: 5.0 mg and 0.25 °/s.
- At the start of each future recording, the first 5 seconds are used for a per-session stationary calibration.
- Calibration is accepted only when 1-second block p90 is at most 6 mg acceleration and 0.30 °/s gyro. Otherwise the global fallback is used.

## Replay results

| Session | Condition | Baseline | First-5s accel p90 | First-5s gyro p90 | Classified states |
|---:|---|---|---:|---:|---|
| 17 | rest | CALIBRATED | 2.04 mg | 0.119 °/s | stationary: 1387 |
| 18 | gentle head movement | BASELINE_REJECTED | 10.43 mg | 0.827 °/s | low-level: 1386 |
| 19 | walking | BASELINE_REJECTED | 89.45 mg | 15.850 °/s | general: 13, walking: 2459 |
| 20 | recovery | BASELINE_REJECTED | 4.46 mg | 0.902 °/s | low-level: 1230 |

### Interpretation

- Session 17 calibration was accepted; its subsequent windows were classified as stationary.
- Session 18 calibration was rejected because the first 5 seconds already contained movement. The rest of that recording was classified as low-level motion.
- Session 19 calibration was rejected because the recording began while walking. Almost all subsequent windows were classified as walking-like, with a small number of general-motion windows.
- Session 20 calibration was rejected primarily because the first 5 seconds had elevated gyroscope variation. Subsequent windows were classified as low-level motion.
- The classifier intentionally does not claim to distinguish gentle head movement from recovery. These feature distributions overlap, so both map to low-level motion in this dataset.

## Legacy PPG/IMU association audit

The prior M3.0.1 exports contained motion context for Session 17 but not Sessions 18–20. This is consistent with the different stream-time origins that caused the earlier association failure. These historical PPG exports cannot be precisely realigned retrospectively because they lack the first-PPG-sample firmware-clock offset. M3.0.2 adds an explicit PPG sync characteristic and a read-back fallback for new recordings.

| Session | Condition | PPG samples with saved motion match | Coverage | First IMU elapsed |
|---:|---|---:|---:|---:|
| 17 | rest | 6047 | 99.9% | 43 ms |
| 18 | head movement | 0 | 0.0% | 4013 ms |
| 19 | walking | 0 | 0.0% | 4013 ms |
| 20 | recovery | 0 | 0.0% | 4013 ms |

## Timing and interpretation limits

- PPG and IMU now use the same ESP32 stream clock for coarse Phase-3 association. PPG sample time is reconstructed from the first-PPG-sample elapsed timestamp plus the nominal 100 Hz sample index; IMU timestamps are nominal 25 Hz read times.
- The association is nearest-neighbour within 120 ms and records the signed timing residual. This is sufficient for coarse motion/PPG quality analysis, not precision pulse-transit-time measurement.
- The initial 5-second calibration assumes the user remains still. For head-movement and walking trials, start recording while stationary, wait until calibration completes, then begin the activity.
- Global thresholds are a device/project starting point derived from one resting session, not universal human constants. Session calibration adapts the limits to the actual frame mounting and recording conditions.
- Motion labels are experimental heuristics. High motion does not automatically invalidate PPG. Compare motion state with PPG contact/SQI and valid-HR coverage.

## Plots

- `motion_state_distribution.png` — replayed classifier states by condition.
- `baseline_calibration_replay.png` — calibration acceptance thresholds.
- `motion_feature_replay.png` — dynamic IMU feature distributions.
