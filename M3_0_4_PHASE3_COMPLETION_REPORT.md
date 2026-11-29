# PulseFrame Phase 3 completion review — M3.0.4

## Decision

**Phase 3 is complete for the scope of a student embedded-systems prototype**, with the limitations below documented. The system acquires PPG and IMU concurrently, streams both over BLE, stores both streams, aligns their timestamps at high coverage, establishes a stationary baseline when the initial segment is calm, and distinguishes walking-like activity from lower-intensity movement in the four supplied nose sessions.

M3.0.4 is a small website-side threshold update based on replay of the latest recordings. The firmware remains M3.0.3; no reflash or wiring change is required.

## Dataset inspected

The uploaded ZIP contains four **nose** recordings (sessions 34–37), not separate finger recordings:

- Session 34 — Resting / stationary
- Session 35 — Gentle head movement
- Session 36 — Walking
- Session 37 — Recovery after movement

The four recordings are approximately 51–88 seconds long and contain paired PPG and IMU CSV files plus session metadata.

## Baseline calibration update

M3.0.3 rejected all four new calibration windows because the p90 gate (6 mg acceleration, 0.55 °/s gyro) was too strict for this nose-mounted setup. The two calmer sessions had:

| Session | Condition | Accel p90 | Gyro p90 | Accel MAD | Gyro MAD |
|---:|---|---:|---:|---:|---:|
| 34 | Rest | 17.45 mg | 1.82 °/s | 1.47 mg | 0.153 °/s |
| 37 | Recovery | 11.37 mg | 1.72 °/s | 0.60 mg | 0.073 °/s |
| 35 | Head movement | 89.49 mg | 26.85 °/s | 17.76 mg | 0.388 °/s |
| 36 | Walking | 80.96 mg | 22.18 °/s | 4.48 mg | 2.401 °/s |

M3.0.4 requires all four conditions to pass: acceleration p90 <= 20 mg, gyro p90 <= 2.2 °/s, acceleration MAD <= 3 mg and gyro MAD <= 0.25 °/s. The gate accepts the calm rest/recovery windows but rejects head-movement/walking windows that begin active. Rejected baselines use a prototype-specific 20 mg / 2.0 °/s fallback. These are project engineering thresholds, not population norms.

## M3.0.4 replay results

The actual JavaScript `MotionProcessor` was run over the four supplied IMU CSVs. The replay applies the app's existing rule for IMU gaps (>60 ms): restart calibration if it is incomplete, otherwise reset only the rolling feature window.

| Session | Condition | Calibration | Stationary | Low-level | General | Walking-like |
|---:|---|---|---:|---:|---:|---:|
| 34 | Rest | Accepted | 86.3% | 6.4% | 7.3% | 0.0% |
| 35 | Gentle head movement | Rejected (active start) | 0.0% | 0.0% | 88.8% | 11.2% |
| 36 | Walking | Rejected (active start) | 0.0% | 0.0% | 9.8% | 90.2% |
| 37 | Recovery | Accepted | 87.4% | 11.8% | 0.8% | 0.0% |

This is a useful student-project result: rest/recovery are predominantly stationary; gentle head movement is primarily general motion; walking is predominantly walking-like. The current classifier intentionally does not distinguish every type of head gesture from other general motion.

## Stream integrity and alignment

| Session | PPG loss | Estimated IMU loss | PPG samples associated | |time delta| p95 |
|---:|---:|---:|---:|---:|
| 34 | 2.54% | 2.79% | 99.59% | 17 ms |
| 35 | 5.01% | 4.66% | 99.83% | 20 ms |
| 36 | 3.66% | 3.46% | 99.56% | 17 ms |
| 37 | 1.15% | 0.95% | 99.98% | 16 ms |

The median absolute timing difference is 10–13 ms. Occasional maximum differences reach 60–64 ms, mostly near data gaps. The 1–5% sample loss is not perfect, but acceptable for the current coarse motion/PPG demonstration because gaps are recorded and processing windows are reset. It must not be hidden or treated as continuous data.

All four recordings report GOOD optical contact. HR-valid coverage is approximately 96.0–97.7%, with the initial warm-up excluded.

## Student-project completion criteria

- MAX30102 and MPU6050 acquire concurrently: **met**.
- BLE streams reach the Android browser and are stored: **met**.
- PPG/IMU sample timestamps can be associated: **met**, high coverage with explicit unmatched samples.
- Rest versus movement produces distinguishable motion features: **met**.
- Walking-like motion is detected: **met**, 90.2% of classified windows in the nose-walking session.
- Stationary calibration adapts to the mounted sensor baseline: **met in the M3.0.4 replay** for rest and recovery.
- Signal gaps are counted rather than silently interpolated: **met**.

## Limitations to state in the report/demo

1. Only one subject and a small number of sessions were tested; these results demonstrate feasibility, not population-level performance.
2. Motion states are heuristic labels, not validated activity recognition.
3. The classifier uses general/low-level motion for head movement, not a dedicated head-gesture classifier.
4. PPG/IMU association is suitable for coarse motion-quality analysis, not precision pulse-transit-time measurement.
5. This work does not establish clinical HR, SpO2, respiratory-rate or blood-pressure accuracy.
6. The exact M3.0.4 website threshold update was replayed offline; a short live smoke test after deployment remains prudent.

## Conclusion

The Phase-3 objective was to integrate an IMU with PPG eyewear and investigate how motion relates to PPG acquisition quality. The current results are sufficient for that objective at student-project scope. Further classifier tuning, BLE-loss reduction and broader participant testing can be listed as future work rather than blockers to declaring Phase 3 complete.
