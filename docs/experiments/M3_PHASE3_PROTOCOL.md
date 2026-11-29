# Motion-aware PPG experiment protocol

## Purpose

Characterise how eyewear-frame motion relates to reflective PPG signal quality and candidate pulse estimates. The protocol is an engineering experiment, not a validated activity-recognition or clinical-monitoring study.

## Acquisition configuration

- PPG: MAX30102 RED and IR channels, nominal 100 Hz.
- Motion: MPU6050 three-axis acceleration and angular rate, nominal 25 Hz.
- Mounting: fixed eyewear optical-sensor mount and a rigidly attached IMU.
- Transport: BLE PPG v1, IMU v1 and PPG stream-sync v1.
- Storage: browser IndexedDB for sessions, metrics and received raw sample blocks.

The end-user application does not ask the wearer to choose a sensor location, movement condition or breathing protocol. For a controlled research experiment, the protocol condition and trial notes should be recorded in a separate researcher-controlled lab log and associated with a session identifier after collection. The application's movement labels are separate from the experimental condition labels.

## Session baseline calibration

At the beginning of each recording, the motion processor uses the first five seconds for session-specific stationary calibration. A controlled experiment should start with the wearer and eyewear frame still during this interval. A data gap during calibration restarts the calibration window. If the opening interval contains substantial movement or fails the consistency checks, the baseline is rejected and the prototype fallback is used.

The M3.0.4 acceptance gate checks all of the following:

| Calibration statistic | Maximum accepted value |
|---|---:|
| Acceleration p90 across five one-second blocks | 20 mg |
| Gyroscope p90 across five one-second blocks | 2.2 °/s |
| Acceleration block-to-block MAD | 3 mg |
| Gyroscope block-to-block MAD | 0.25 °/s |

When the gate is rejected, the implementation uses its fallback limits of 20 mg acceleration dynamic RMS and 2.0 °/s gyroscope dynamic RMS. The accepted-session adaptive thresholds are derived from the session's own median and MAD. These values are prototype-specific; they are not physiological norms or universal motion boundaries.

## Experimental motion states

| State | Interpretation in this implementation |
|---|---|
| `CALIBRATING` | Collecting the initial stationary baseline |
| `WARMING_UP` | Baseline available; rolling feature window is not yet full |
| `STATIONARY` | Features remain within the current stationary limits |
| `LOW_LEVEL_MOTION` | Motion above stationary limits but below the general-motion region |
| `GENERAL_MOTION` | More substantial movement not classified as walking-like |
| `WALKING_LIKE` | Periodic acceleration features meet the walking-like heuristic |

These are heuristic labels. General motion is not a dedicated head-gesture detector, and walking-like is not a validated gait classification.

## Example conditions

The four-condition evaluation used short separate recordings of:

| Condition | Example procedure |
|---|---|
| Resting / stationary | Remain seated and keep head/frame still |
| Gentle head movement | Slowly turn left/right and look slightly up/down |
| Walking | Walk slowly on a level, clear path with all hardware securely mounted |
| Recovery | Remain still after a period of movement |

For repeatability, use the same eyewear geometry and sensor mounting, begin with a stationary calibration interval, record the condition label outside the end-user app, and repeat each condition several times where practical. Do not walk with loose wires or unsecured electronics.

## Data recorded

- Raw RED/IR PPG samples with sample indices and stream time offset.
- Raw IMU axes, elapsed timestamps and derived motion features.
- PPG/IMU association status, signed timing residual and alignment coverage.
- Pulse estimates, detector agreement and signal-quality/contact state.
- Missing, duplicate and invalid sample counters and explicit gap/contact events.
- Session-level summary metrics.

## Analysis questions

1. Do motion features separate stationary, general-motion and walking-like conditions in repeated trials?
2. How do pulse-estimation availability and signal quality vary across motion conditions?
3. Does optical contact remain stable during movement and recovery?
4. How much sample loss occurs on each BLE stream?
5. What fraction of PPG samples receive an IMU association within the configured ±65 ms tolerance?
6. Are results repeatable across repeated trials and different wearers?

## Interpretation limits

- The current four short recordings came from one wearer and do not establish general performance.
- Movement labels and scores are heuristic, not validated activity recognition.
- Shared ESP32 elapsed time supports coarse motion/PPG correlation only. It is not a precision hardware sampling clock and is unsuitable for pulse-transit-time analysis.
- PPG-derived pulse and respiratory-rate estimates are experimental; no simultaneous independent reference is available in the four-session motion evaluation.
- No calibrated SpO₂ percentage or blood-pressure estimate is provided.
