# Phase 3 — Motion-aware PPG experiment protocol (M3.0.3)

## Purpose

Measure IMU motion alongside PPG and investigate how head/frame movement relates to PPG signal quality and candidate HR. This is an engineering characterization experiment, not a validated activity-recognition or medical-monitoring study.

## Sampling

- PPG: nominal 100 Hz, RED + IR.
- IMU: nominal 25 Hz, 3-axis acceleration and 3-axis angular rate.
- M3.0.2 introduced a first-PPG-sample timestamp on the same ESP32 stream clock used by IMU samples. M3.0.3 defers association until an IMU sample at least 22 ms after the PPG timestamp has arrived, then chooses the nearest IMU sample within ±65 ms. This reduces past-only association bias from asynchronous BLE notifications. It remains coarse software association, not precision synchronization, and must not be used for PTT claims.

## Session baseline calibration

At the beginning of every recording, the first 5 seconds of IMU samples are used for a stationary baseline calibration. The user should put on/secure the glasses, begin the recording while seated or otherwise stationary, and keep their head and frame still during these first 5 seconds. Begin the requested activity only after this calibration period.

The global fallback values are seeded from the stationary Phase-3 Sessions 17, 25 and 29 recordings:

- 1-second dynamic acceleration RMS p95: approximately 3.04 mg.
- The pooled resting 1-second dynamic gyro RMS p95 is approximately 0.707 °/s.
- Conservative fallback stationary limits: 5.0 mg and 0.85 °/s.

A session calibration is accepted only if the p90 across its five 1-second calibration blocks is no greater than 6 mg acceleration and 0.55 °/s gyroscope variation. If it fails, PulseFrame retains the global fallback limits (5.0 mg and 0.85 °/s) and marks the baseline `BASELINE_REJECTED`. For an accepted calibration, limits are adapted from the session median and MAD: acceleration uses `max(5.0 mg, median + max(5×MAD, 1.0 mg))`; gyroscope uses `max(0.12 °/s, median + max(5×MAD, 0.05 °/s))`. A data gap during calibration restarts the 5-second calibration; a gap after calibration resets the feature window but preserves the accepted baseline.

These global values are project/device starting thresholds derived from one resting recording; they are not universal human constants. Per-session calibration accommodates differences in board mounting, frame fit, orientation, and individual stillness.

## Experimental motion states

| State | Meaning |
|---|---|
| `CALIBRATING` | Collecting the initial 5-second stationary baseline |
| `WARMING_UP` | Baseline is ready, but the 4-second rolling feature window is not full after a reset/gap |
| `STATIONARY` | Acceleration and gyroscope dynamic RMS remain within calibrated stationary limits |
| `LOW_LEVEL_MOTION` | Motion is above the stationary limits but below the general-motion threshold |
| `GENERAL_MOTION` | More substantial non-walking-like motion |
| `WALKING_LIKE` | Strong periodic acceleration in a walking-like frequency range |

These are transparent engineering heuristics, not validated activity labels. Gentle head movement and recovery can overlap in their IMU feature distributions; the classifier intentionally does not claim to distinguish them reliably yet.

## Conditions

Record separate sessions, keeping the glasses, sensor position, frame mounting and room conditions as consistent as practical. Begin every session with 5 stationary seconds before starting the named activity.

| Condition | Suggested duration | Procedure |
|---|---:|---|
| Resting / stationary | 60 s | Sit comfortably and remain still throughout. |
| Gentle head movement | 60 s | First 5 s still; then slowly turn left/right and look slightly up/down. |
| Walking | 60 s | First 5 s still; then walk slowly on a clear, level path only if the glasses and all wires are securely mounted. |
| Recovery | 60–120 s | Start recording after movement, remain still for the first 5 s and continue resting. |

Repeat each condition 2–3 times where practical. Do not force movement or continue if uncomfortable. Do not walk with unsecured electronics or wires.

## App session metadata

For each recording, select:

- Sensor location: actual PPG position (initially `nose`; use `finger` only for a bench/reference test).
- Recording protocol: usually `Natural breathing` unless breathing is the study variable.
- Activity condition: `Resting / stationary`, `Gentle head movement`, `Walking`, or `Recovery`.
- Notes: glasses fit, sensor pressure, frame orientation, any adjustment or interruption.

The activity condition is the user-entered experiment label. The app's motion state is a separate experimental estimate and should not be assumed to equal the protocol label.

## What PulseFrame records

- Raw PPG RED/IR samples and optical contact validity.
- Raw IMU acceleration (mg) and angular rate (°/s), with ESP32 elapsed timestamps.
- PPG first-sample stream offset and sync status/source.
- Nearest IMU motion feature associated with each PPG sample, signed timing residual and alignment coverage.
- Rolling dynamic acceleration RMS, gyro RMS, motion score and motion state.
- Baseline calibration statistics, acceptance/rejection and stationary thresholds.
- Missing/duplicate IMU sample counts and IMU stream-gap events.

## Analysis questions

1. Does the motion score rise during deliberately moving conditions?
2. Are walking-like labels associated with periodic acceleration magnitude?
3. Do PPG quality, detector agreement, optical contact or reportable-HR-window coverage change during higher-motion periods?
4. Does PPG quality recover during recovery?
5. Are results repeatable across repeated trials?
6. What fraction of PPG samples receive a nearby IMU feature within the 65 ms association tolerance?

## Interpretation limits

- Motion labels and score are experimental heuristics, not validated activity recognition.
- High motion does not automatically invalidate PPG; first inspect the empirical relationship between motion and signal quality.
- The global fallback is derived from three supplied resting recordings and is not a universal constant; session calibration is preferred when accepted.
- Shared ESP32 elapsed time supports coarse Phase-3 correlation only. PPG time is reconstructed from the first PPG FIFO sample timestamp and nominal 100 Hz sample index. This is not suitable for precision PTT.
- PPG-derived HR, SQI and respiratory estimates remain experimental. RED/IR ratio is not calibrated SpO₂.
