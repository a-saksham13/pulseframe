# PulseFrame M3.0.4 release notes

## Summary

M3.0.4 is a small Phase-3 motion-classifier refinement based on four new nose-mounted recordings: rest, gentle head movement, walking and recovery. It changes the browser-side calibration gate and fallback motion thresholds. The ESP32 firmware remains M3.0.3; no firmware reflash, wiring change, BLE protocol change or IndexedDB migration is required.

## Why this change was needed

In the four latest recordings, the previous M3.0.3 calibration gate rejected all four initial five-second baselines. The two calmer sessions had acceleration p90 values of approximately 17.45 mg and 11.37 mg, and gyroscope p90 values of 1.82 °/s and 1.72 °/s. The earlier 6 mg / 0.55 °/s gate was too strict for this nose-mounted setup. The head-movement and walking calibration windows were much more active and had substantially higher block variability.

## Updated calibration

Calibration is accepted only when all four conditions pass across five one-second feature blocks:

- Acceleration dynamic-RMS p90 <= 20 mg.
- Gyroscope dynamic-RMS p90 <= 2.2 °/s.
- Acceleration dynamic-RMS MAD <= 3 mg.
- Gyroscope dynamic-RMS MAD <= 0.25 °/s.

Accepted sessions retain their own adaptive limits using baseline median + 5 x MAD (with small safety floors). This captures the noise/micro-motion floor of the current mounting while rejecting clearly active first-five-second windows.

If calibration is rejected, the prototype-specific fallback is 20 mg acceleration RMS and 2.0 °/s gyroscope RMS. These are engineering thresholds for this prototype and dataset, not universal thresholds for all people, frames or IMU boards.

## Replay of the four supplied M3.0.3 sessions

| Session | Condition | Calibration | STATIONARY | LOW_LEVEL | GENERAL | WALKING_LIKE |
|---:|---|---|---:|---:|---:|---:|
| 34 | Resting / stationary | Accepted | 86.3% | 6.4% | 7.3% | 0.0% |
| 35 | Gentle head movement | Rejected (active start) | 0.0% | 0.0% | 88.8% | 11.2% |
| 36 | Walking | Rejected (active start) | 0.0% | 0.0% | 9.8% | 90.2% |
| 37 | Recovery after movement | Accepted | 87.4% | 11.8% | 0.8% | 0.0% |

The active head-movement and walking recordings are not used as stationary baselines. They remain classifiable using the global fallback. The replay uses the actual stored IMU samples, applies the same >60 ms gap handling as the browser, and runs the updated JavaScript `MotionProcessor`.

## PPG/IMU association and data integrity

The four sessions have 99.56–99.98% PPG-to-IMU association coverage. The absolute timing-delta p95 is 16–20 ms, with occasional maximum deltas of 60–64 ms around gaps. PPG sample loss is 1.15–5.01%; estimated IMU sample loss is 0.95–4.66%. This is adequate for coarse student-project motion/PPG quality comparisons when affected windows are flagged/reset, but it is not precision synchronization and must not be used for PTT.

## Scope and limitations

- Motion labels are rule-based engineering labels, not validated activity recognition.
- The head-movement class is represented as general/low-level motion; the system does not claim to identify all head gestures.
- A five-second calibration assumes the wearer remains still. If the activity starts immediately, calibration is correctly rejected and fallback thresholds are used.
- Motion does not automatically invalidate PPG; the project studies how quality changes with motion.
- No HR, SpO2, respiratory-rate or BP clinical accuracy claim is introduced.
