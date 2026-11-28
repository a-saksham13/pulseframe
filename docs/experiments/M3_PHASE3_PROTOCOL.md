# Phase 3 — Motion-aware PPG experiment protocol

## Purpose

Measure IMU motion alongside PPG and investigate how head/frame movement relates to PPG signal quality and candidate HR. This is an engineering characterization experiment, not a validated activity-recognition or medical-monitoring study.

## Sampling

- PPG: nominal 100 Hz, RED + IR.
- IMU: nominal 25 Hz, 3-axis acceleration and 3-axis angular rate.
- Both streams share the firmware's stream-start time origin, but their timestamps are not a precision synchronization mechanism. Do not use these measurements for PTT claims.

## Conditions

Record separate sessions, keeping the glasses, sensor position, frame mounting and room conditions as consistent as practical.

| Condition | Suggested duration | Procedure |
|---|---:|---|
| Resting / stationary | 60 s | Sit comfortably; keep head and frame still. |
| Gentle head movement | 60 s | Slowly turn left/right, then look slightly up/down. Avoid sudden or uncomfortable movements. |
| Walking | 60 s | Walk slowly on a clear, level path only if the glasses and all wires are securely mounted. |
| Recovery | 60–120 s | Sit still after movement and allow the signal to settle. |

Repeat each condition 2–3 times when convenient. Do not force movement, exercise or breathing changes. Stop if uncomfortable. Do not walk with unsecured electronics or wires.

## App session metadata

For each recording, select:

- Sensor location: the actual PPG position (initially `nose`; use `finger` only for a bench/reference test).
- Recording protocol: usually `Natural breathing` unless the breathing protocol itself is under study.
- Activity condition: `Resting / stationary`, `Gentle head movement`, `Walking`, or `Recovery`.
- Notes: glasses fit, sensor pressure, frame orientation, any adjustment or interruption.

The activity condition is the experiment label entered by the user. The app's rule-based motion state is a separate experimental estimate; it should not be assumed to equal the protocol label. The reported state is recalculated at 25 Hz over overlapping rolling windows (up to 4 seconds), so state-count percentages are not percentages of independent, non-overlapping activity bouts.

## What PulseFrame records

- Raw PPG RED/IR samples and optical contact validity.
- Raw IMU acceleration (mg) and angular rate (°/s), with elapsed timestamps.
- Rolling dynamic acceleration RMS and gyro RMS.
- Experimental motion score and heuristic labels (`REST_LIKE`, `WALKING_LIKE`, `HEAD_MOVEMENT_LIKE`, `GENERAL_MOTION`, `WARMING_UP`).
- Missing/duplicate IMU sample counts and IMU stream-gap events.
- Motion features associated with the nearest preceding IMU sample for each PPG sample, including an age field. This is a coarse association, not exact sample synchronization.

## Analysis questions

1. Does the motion score rise during the deliberately moving conditions?
2. Are walking-like labels associated with periodic acceleration magnitude?
3. Do PPG quality score, detector agreement, contact status or reportable-HR-window coverage change during higher-motion periods?
4. Does the PPG recover during the recovery segment?
5. Are the results repeatable across repeated trials?

## Important interpretation limits

- Motion labels and motion score are transparent heuristics, not validated activity recognition.
- High motion is not automatically used to invalidate PPG in this release. First collect labeled data and inspect the relationship.
- A motion score is not an exercise intensity, calorie or health metric.
- The shared stream-start clock supports coarse Phase 3 correlation only. It is not suitable for precise PTT measurement.
- PPG-derived HR and all other PulseFrame outputs remain experimental and are not medical measurements.
