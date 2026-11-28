# M3.0.2 Phase-3 replay summary

The M3.0.2 JavaScript `MotionProcessor` was replayed against the four supplied M3.0.1 IMU recordings.

| Session | Condition | Baseline | Classified windows after calibration |
|---:|---|---|---|
| 17 | Rest | CALIBRATED | 1,387 STATIONARY |
| 18 | Gentle head movement | BASELINE_REJECTED | 1,386 LOW_LEVEL_MOTION |
| 19 | Walking | BASELINE_REJECTED | 2,459 WALKING_LIKE; 13 GENERAL_MOTION |
| 20 | Recovery | BASELINE_REJECTED | 1,230 LOW_LEVEL_MOTION |

Session 17 seeds the global fallback from its stationary first-five-second reference. Sessions 18–20 are not used to estimate stationary thresholds because their first five seconds include the activity condition. A future activity recording must begin with five stationary seconds, followed by the selected activity.

## Calibration policy

- Global fallback stationary limits: 5.0 mg dynamic acceleration RMS and 0.25 degrees/second dynamic gyroscope RMS.
- Automatic per-session calibration: first 5 seconds at nominal 25 Hz.
- Accept calibration only if the 90th percentile of the five 1-second block RMS values is no greater than 6 mg acceleration and 0.30 degrees/second gyro.
- Accepted session limits use median + 4 MAD, with the global limits as floors.
- A gap before calibration finishes restarts the calibration window. A gap after calibration only resets the rolling feature window.

These are device/project engineering thresholds derived from one user's resting recording, not universal human constants. Per-session calibration remains the preferred source when it passes its stillness checks.

## Interpretation

The walking condition is clearly separated by the current periodic-motion rule. Gentle head movement and recovery are grouped as LOW_LEVEL_MOTION because their measured feature distributions overlap in this small dataset. The classifier is heuristic and has not been validated as a general activity-recognition system.

## PPG/IMU timing

M3.0.2 reports the first PPG FIFO sample's elapsed time on the ESP32 stream clock, also used by IMU packets. The browser reconstructs nominal PPG sample times at 100 Hz and associates each with the nearest IMU sample within 120 ms. This is coarse Phase-3 alignment only; it is not a precision synchronisation method and must not be used for PTT.

Older sessions 18–20 cannot be retroactively aligned because their M3.0.1 PPG exports did not preserve this first-sample clock offset. New sessions recorded with matching M3.0.2 firmware and website will carry explicit alignment status and residuals.
