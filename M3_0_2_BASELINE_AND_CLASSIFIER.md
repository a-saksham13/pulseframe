# M3.0.2 baseline and motion classifier

## Why not one universal stationary baseline?

A common device-level fallback is useful, but measured IMU noise and feature values depend on how the GY-521 is mounted, frame orientation, loose wires, fit and natural stillness. Therefore M3.0.2 combines a global starting point with a short per-session calibration.

## Global fallback from the user's Session 17

The stationary Session 17 recording produced approximately:

- 1-second dynamic-acceleration RMS p95: 3.04 mg.
- 1-second dynamic-gyro RMS p95: 0.132 °/s.

Conservative fallback limits are set to:

- Acceleration dynamic RMS: 5.0 mg.
- Gyroscope dynamic RMS: 0.25 °/s.

These are project-specific seeds, not universal physiological constants.

## Per-session calibration

At each recording start, the first 125 valid IMU samples (5 seconds at 25 Hz) are divided into five non-overlapping 1-second blocks. For each block, dynamic RMS is calculated across the three acceleration axes and the three gyroscope axes. Calibration acceptance uses the p90 of the five block values.

Accept if:

- Acceleration p90 <= 6.0 mg.
- Gyroscope p90 <= 0.30 °/s.

If accepted, stationary limits are:

- `max(5.0 mg, accelMedian + max(4 * accelMAD, 1.0 mg))`
- `max(0.25 °/s, gyroMedian + max(4 * gyroMAD, 0.05 °/s))`

If rejected, the Session-17 global fallback thresholds remain active. A data gap during initial calibration restarts calibration. A gap after calibration clears the four-second rolling window while preserving the baseline.

**User protocol:** start recording while stationary and keep the glasses/head still for the first 5 seconds. Begin head movement or walking after that calibration period.

## Motion features

- Rolling window: 4 seconds at 25 Hz.
- Acceleration dynamic RMS: square root of the sum of the per-axis variances.
- Gyroscope dynamic RMS: same calculation across the three angular-rate axes.
- Walking periodicity: normalized autocorrelation peak of acceleration magnitude over candidate movement frequencies 0.7–3.0 Hz.

## Motion states

- `STATIONARY`: acceleration and gyro dynamic RMS are both within active limits.
- `LOW_LEVEL_MOTION`: above baseline but below general-motion limits.
- `GENERAL_MOTION`: acceleration dynamic RMS >= 15 mg or gyro dynamic RMS >= 3 °/s.
- `WALKING_LIKE`: acceleration dynamic RMS >= 30 mg, autocorrelation >= 0.35 and frequency 0.7–3.0 Hz.
- `CALIBRATING` / `WARMING_UP`: no activity label yet.

Walking-like rules take precedence over general motion; stationary is evaluated after walking-like. The classifier is intentionally conservative and transparent.

## Replay of the four supplied recordings

The exact M3.0.2 JavaScript `MotionProcessor` was replayed on Sessions 17–20:

| Session | Condition | First-5s accel p90 | First-5s gyro p90 | Calibration | Main classified state |
|---:|---|---:|---:|---|---|
| 17 | Rest | 2.04 mg | 0.119 °/s | Accepted | STATIONARY |
| 18 | Gentle head movement | 10.43 mg | 0.827 °/s | Rejected | LOW_LEVEL_MOTION |
| 19 | Walking | 89.45 mg | 15.850 °/s | Rejected | WALKING_LIKE |
| 20 | Recovery | 4.46 mg | 0.902 °/s | Rejected | LOW_LEVEL_MOTION |

Session 20 fails calibration primarily because gyroscope variation exceeds the stationary acceptance limit. Session 18 and 19 fail because their first 5 seconds already contain movement. This is expected; future trials should begin with 5 still seconds before the labelled activity.

The classifier does not distinguish head movement from recovery because those feature ranges overlap in the small set of four recordings.

## Limits

This is a heuristic motion classifier, not validated activity recognition. Motion is not used as an automatic PPG rejection signal. M3.0.2 stores the aligned motion and PPG quality data so the relationship can be evaluated empirically.
