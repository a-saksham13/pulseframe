# M3.0.3 baseline and PPG/IMU association design

## Why the baseline changed

M3.0.2 used a session calibration acceptance limit of 0.30 °/s gyro p90 and a global fallback of 0.25 °/s. In the supplied newer resting sessions, finger rest Session 25 had five-block gyro p90 about 0.450 °/s and nose rest Session 29 about 0.483 °/s. These valid resting examples were therefore rejected by the old gate and then classified as low-level motion against an overly low fallback.

The global fallback has been updated using the supplied stationary Sessions 17, 25 and 29. The fallback limits are 5.0 mg dynamic acceleration RMS and 0.85 °/s dynamic gyroscope RMS. The pooled resting 1-second feature p95 values used as context are approximately 4.46 mg and 0.707 °/s.

These are project-device starting values, not population-level baselines. Mounting, board noise, glasses fit, orientation and stillness affect them. The accepted session baseline remains preferred.

## Session calibration

- Duration: 5 s at nominal 25 Hz.
- Split into five one-second blocks.
- Compute dynamic acceleration and gyro RMS for each block.
- Compute median, MAD and p90 across blocks.
- Accept when acceleration p90 <= 6 mg and gyro p90 <= 0.55 °/s.
- For accepted baselines:
  - acceleration limit = `max(5.0, median + max(5*MAD, 1.0))` mg
  - gyro limit = `max(0.12, median + max(5*MAD, 0.05))` °/s
- If rejected, use global fallback 5.0 mg / 0.85 °/s.
- If a data gap occurs during calibration, restart the five-second calibration. After acceptance, a later gap resets the rolling feature window but preserves baseline statistics.

The operator must keep the glasses/head stationary during the first five seconds of every recording. Do not begin the named head-movement or walking condition until the calibration interval has completed.

## Motion states

- `CALIBRATING`: collecting the first five seconds.
- `WARMING_UP`: accepted/fallback baseline exists but the four-second feature window is not full after startup or a gap.
- `STATIONARY`: acceleration and gyro dynamic RMS are within the session/global limits.
- `LOW_LEVEL_MOTION`: above stationary limits but below general-motion thresholds.
- `GENERAL_MOTION`: acceleration dynamic RMS >= 15 mg or gyro dynamic RMS >= 3 °/s, unless the walking-like rule applies.
- `WALKING_LIKE`: acceleration dynamic RMS >= 30 mg, autocorrelation periodicity >= 0.35 and dominant periodic frequency within 0.7–3.0 Hz.

Motion score is relative to the maximum of acceleration/gyro baseline ratios. It is an experimental index, not a physical activity or medical score.

## Why M3.0.2 timestamp matching was biased

PPG and IMU use a shared ESP32 elapsed-time reference, but they arrive on separate BLE characteristics at different notification times. PPG is nominally 100 Hz and IMU 25 Hz. M3.0.2 chose the nearest IMU feature already present when each PPG notification was handled. That is a past-only search and naturally biased the signed residual negative.

Across 47,931 stored associations, M3.0.2 had median absolute residual 66 ms, p95 108 ms and 50.57% over the 65 ms tolerance.

## M3.0.3 deferred nearest association

For each PPG sample/metric:

1. Convert the sample index to the shared ESP32 stream time using the PPG stream-sync offset and nominal 10 ms sample spacing.
2. Queue the PPG row/metric instead of immediately attaching the latest IMU sample.
3. Wait until the latest received IMU elapsed timestamp is >= target PPG time + 22 ms. This ensures that the normal future-side 25 Hz notification has had an opportunity to arrive.
4. Search retained timestamped IMU feature history in both directions and choose the nearest actual timestamp.
5. Accept only within ±65 ms. Otherwise record `NO_NEARBY_IMU`.
6. Resolve a row after 250 ms timeout or at stream end even if the future bracket did not arrive.

The 22 ms bracket wait is a queueing policy, not a sensor latency correction. A 65 ms tolerance is for coarse motion context only. It is not suitable for PTT.

## Replay interpretation

The M3.0.3 replay runs the updated motion processor on the supplied eight IMU streams and compares each PPG timestamp with the nearest sample in the complete IMU stream. This is a replay estimate of the deferred search result, not a live BLE event-order simulation or a physical M3.0.3 measurement. Actual new sessions must be inspected for stored `MATCHED` status, association residual and coverage.
