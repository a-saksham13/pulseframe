# M3.0.2 test results

## Automated regression

The following checks passed in the current project workspace:

```text
node --check docs/js/app.js        PASS
node --check docs/js/ble.js        PASS
node --check docs/js/motion.js     PASS
npm test                           PASS
```

`npm test` runs five suites:

1. PPG/IMU/sync protocol decoding and PPG processor regression.
2. Session validation and summary calculations.
3. Optical contact and SpO₂ quality-gate regression.
4. Motion calibration, global fallback, state classification, sample-gap handling (restart calibration if interrupted; preserve accepted baseline after calibration) and temporal association.
5. Firmware/BLE/app static contract checks, including the PPG-sync characteristic and shared-clock association gate.

A static HTML audit found 85 unique element IDs with no duplicates. All 15 service-worker precache assets exist in `docs/`.

## Replay on supplied motion recordings

The exact M3.0.2 JavaScript `MotionProcessor` was replayed on all four uploaded IMU recordings:

| Session | Condition | Baseline result | Main state after calibration |
|---:|---|---|---|
| 17 | Rest | CALIBRATED | STATIONARY |
| 18 | Gentle head movement | BASELINE_REJECTED | LOW_LEVEL_MOTION |
| 19 | Walking | BASELINE_REJECTED | WALKING_LIKE |
| 20 | Recovery | BASELINE_REJECTED | LOW_LEVEL_MOTION |

The classifier correctly avoids using the moving first five seconds of Sessions 18–20 as a stationary baseline. Session 19 produces 2,459 WALKING_LIKE rolling assessments and 13 GENERAL_MOTION assessments after its calibration period. Session 17 produces 1,387 STATIONARY assessments.

Session 18 and Session 20 are deliberately grouped into LOW_LEVEL_MOTION. The four recordings do not provide evidence to reliably distinguish gentle head movement from recovery.

## Legacy timestamp audit

The M3.0.1 PPG exports had 99.9% saved PPG-to-IMU associations for Session 17, but zero saved motion associations for Sessions 18–20. The older PPG exports did not preserve the first PPG sample's ESP32 elapsed-time offset, so those three sessions cannot be accurately realigned retroactively.

M3.0.2 adds a separate PPG sync characteristic with notification and read-back recovery. The browser only associates motion with PPG when this shared-clock sync is confirmed. A zero-offset fallback retains raw data but is explicitly marked unaligned.

## Physical test status

The replay and automated tests passed, including a regression test that confirms an IMU gap during initial calibration restarts the five-second calibration window. The Arduino firmware has not been compiled against the user's exact local Arduino core and library versions or run on the physical XIAO in this environment. The next required device check is the M3.0.2 upload followed by a 30-second stationary phone recording verifying:

- PPG approximately 3,000 samples.
- IMU approximately 750 samples.
- Session calibration accepted if the first 5 seconds are stationary.
- PPG/IMU alignment status `firmware_shared_stream_clock_v1`.
- Alignment coverage ideally near 100%, subject to BLE delivery and the 120 ms matching tolerance.
- Exported PPG CSV contains populated motion fields.
