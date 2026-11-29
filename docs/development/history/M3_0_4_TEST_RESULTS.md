# M3.0.4 verification results

## Automated tests

`npm test` completed successfully. All six Node.js test suites passed:

1. `protocol_processor_test.mjs`
2. `session_validation_test.mjs`
3. `contact_monitor_test.mjs`
4. `imu_motion_test.mjs` (including new pilot-baseline acceptance and active-start rejection cases)
5. `motion_association_test.mjs`
6. `m3_firmware_static_test.mjs`

All JavaScript files under `docs/js/` and `docs/sw.js` passed `node --check`.

## Real-session replay

The updated JavaScript `MotionProcessor` was replayed against the four nose-mounted IMU recordings, using the same gap policy as the browser (`>60 ms`: restart calibration if still calibrating, otherwise reset the rolling feature window).

| Trial | Condition | Baseline | Stationary | Low-level | General | Walking-like |
|---:|---|---|---:|---:|---:|---:|
| A | Rest | Accepted | 86.3% | 6.4% | 7.3% | 0.0% |
| B | Gentle head movement | Rejected (active start) | 0.0% | 0.0% | 88.8% | 11.2% |
| C | Walking | Rejected (active start) | 0.0% | 0.0% | 9.8% | 90.2% |
| D | Recovery | Accepted | 87.4% | 11.8% | 0.8% | 0.0% |

The de-identified aggregate replay summary is in `analysis/phase3_m3_0_4_summary.csv`. Original filenames and raw PPG recordings are not part of this repository.

## Integrity and synchronization

- PPG missing-sample proportion: 1.15–5.01% across the four sessions.
- Estimated IMU missing-sample proportion: 0.95–4.66%.
- PPG-to-IMU association coverage: 99.56–99.98%.
- Absolute association timing-delta p95: 16–20 ms.

Gaps remain visible in metadata and reset affected processing windows. This is adequate for coarse student-project motion/PPG analysis, not precision PTT.

## Limitations

The new threshold gate and real-session replay were tested offline. The M3.0.4 website should receive a short live smoke test after deployment. Firmware remains the previously working M3.0.3 build and is unchanged. This is not clinical validation or population-level activity-recognition validation.
