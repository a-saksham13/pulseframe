# M3.0.3 Phase-3 replay summary

## Dataset

Eight paired PPG/IMU sessions from the supplied `Pulseframe finger and nose recordings.zip` were used:

| Session | PPG location | Activity label |
|---:|---|---|
| 25 | Finger | Rest |
| 26 | Finger | Gentle head movement |
| 27 | Finger | Walking |
| 28 | Finger | Recovery |
| 29 | Nose | Rest |
| 30 | Nose | Gentle head movement |
| 31 | Nose | Walking |
| 32 | Nose | Recovery |

The updated JavaScript `MotionProcessor` was replayed against each IMU CSV. PPG timestamps were then matched offline against the nearest timestamp in the complete IMU CSV to estimate what deferred nearest-sample association should select.

## Replay results

| Session | Condition | Baseline | Accel limit (mg) | Gyro limit (°/s) | Main states after calibration | Offline PPG alignment |
|---:|---|---|---:|---:|---|---:|
| 25 | Finger rest | Accepted | 5.00 | 0.812 | 1,520 stationary | 99.91% |
| 26 | Finger head movement | Accepted | 5.00 | 0.494 | 769 stationary; 778 low-level | 99.93% |
| 27 | Finger walking | Rejected | 5.00 | 0.850 | 1,141 walking-like; 469 general | 99.81% |
| 28 | Finger recovery | Accepted | 5.00 | 0.130 | 1,356 stationary; 46 low-level | 99.92% |
| 29 | Nose rest | Accepted | 5.00 | 0.670 | 855 stationary; 77 low-level | 99.98% |
| 30 | Nose head movement | Rejected | 5.00 | 0.850 | 1,010 general; 78 walking-like | 99.94% |
| 31 | Nose walking | Rejected | 5.00 | 0.850 | 1,321 walking-like; 294 general | 99.93% |
| 32 | Nose recovery | Rejected | 5.00 | 0.850 | 779 low-level; 823 warming-up | 99.81% |

Each session includes 124 calibration samples in the `CALIBRATING` state. Sessions 27, 30, 31 and 32 were rejected because the first five-second block was not sufficiently stationary. This is expected when the activity starts too early or movement continues into the calibration period. For the next recordings, begin the session while still and wait five seconds before activity.

## Interpretation

### Baseline

- Both resting sessions (25 and 29) now pass calibration under the updated 0.55 °/s gyro p90 gate.
- Finger head-movement session 26 passes the initial calibration, then divides approximately evenly between stationary and low-level movement. This is consistent with a relatively subtle head-movement recording.
- Finger recovery session 28 passes calibration and is predominantly stationary.
- The four rejected sessions show that the initial five seconds must remain stationary. The fallback is used rather than learning an active movement as a resting baseline.

### Motion classification

- Walking sessions (27 and 31) are predominantly walking-like/general-motion.
- Nose head movement (30) is predominantly general motion.
- Finger head movement (26) is detected as low-level movement in about half of the post-calibration rolling windows.
- Recovery session 32 is not a clean stationary recovery example at its beginning; it remains low-level/warming-up after calibration rejection.
- The classifier does not attempt to distinguish head movement from recovery when their feature distributions overlap.

### PPG/IMU association

The old M3.0.2 stored associations were made using only IMU notifications already received when a PPG packet was processed. Across 47,931 stored associations:

- Median absolute timing difference: 66 ms.
- p95 absolute timing difference: 108 ms.
- 50.57% exceeded the new 65 ms target tolerance.

Searching each PPG timestamp against the complete corresponding IMU timeline gives the nearest-sample target distribution:

- 49,772 PPG sample timestamps examined.
- Mean per-session alignment coverage within ±65 ms: approximately 99.90%.
- Per-session median absolute difference: 10–13 ms.
- Per-session p95 absolute difference: 17–20 ms.
- A small number of samples exceed 65 ms where the stored IMU stream has gaps; they remain unmatched rather than being assigned to a distant sample.

This complete-stream calculation is an offline estimate of the deferred search result. It is **not** a live M3.0.3 firmware/Android measurement. Physical verification must inspect the actual `MATCHED` statuses and session alignment summary after flashing M3.0.3.

## Visuals

- `analysis/phase3_m3_0_3/motion_state_distribution_m3_0_3.png`
- `analysis/phase3_m3_0_3/motion_features_by_condition_m3_0_3.png`
- `analysis/phase3_m3_0_3/baseline_thresholds_m3_0_3.png`
- `analysis/phase3_m3_0_3/alignment_delta_comparison_m3_0_3.png`

## Limitations

This replay checks software behaviour against prior recordings. It does not validate clinical HR, SpO₂, respiratory rate, PTT, activity recognition or motion-artifact removal. The current alignment is coarse temporal association for Phase-3 analysis only.
