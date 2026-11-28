# M3.0.3 verification results

## Automated tests

Executed from the project root using Node.js v22.16.0:

```bash
npm test
```

All six chained test programs completed successfully:

1. `protocol_processor_test.mjs` — BLE packet decoding, HR/morphology filter branches, synthetic HR, respiratory modulation and calibration safeguards.
2. `session_validation_test.mjs` — session protocol labels, sample gaps/duplicates and summaries.
3. `contact_monitor_test.mjs` — contact-loss, recovery and channel-quality gates.
4. `imu_motion_test.mjs` — baseline calibration, fallback, motion classification and synchronization helpers.
5. `motion_association_test.mjs` — nearest-sample matching with future samples and future-bracket wait behaviour.
6. `m3_firmware_static_test.mjs` — I²C/sensor addresses, BLE UUID/payload contract, deferred association, single stream-start call and final PPG FIFO drain.

Additional checks:

- `node --check docs/js/app.js` — pass.
- `node --check docs/js/ble.js` — pass.
- `node --check docs/js/motion.js` — pass.
- Firmware static assertions — pass.
- Replay script against Sessions 25–32 — completed.

## Replay observations

The updated motion processor classified:

- Session 25 (finger rest): baseline accepted; 1,520 stationary windows after 124 calibration windows.
- Session 26 (finger head movement): baseline accepted; 769 stationary and 778 low-level-motion windows after calibration.
- Session 27 (finger walking): calibration rejected because the initial segment was active; walking-like/general-motion states dominated.
- Session 28 (finger recovery): baseline accepted; 1,356 stationary and 46 low-level-motion windows.
- Session 29 (nose rest): baseline accepted; 855 stationary and 77 low-level-motion windows.
- Session 30 (nose head movement): calibration rejected because the initial segment was active; general-motion dominated.
- Session 31 (nose walking): calibration rejected because the initial segment was active; walking-like/general-motion dominated.
- Session 32 (nose recovery): calibration rejected because the initial segment was not sufficiently stationary; low-level-motion/warming-up remained.

Offline nearest-sample replay against the complete IMU stream:

- Mean per-session alignment coverage: 99.90% within ±65 ms.
- Per-session median absolute timing difference: 10–13 ms.
- Per-session p95 absolute timing difference: 17–20 ms.

This is an offline nearest-neighbour target analysis over complete recorded streams. It is not a live BLE test of the deferred M3.0.3 queue and it is not precision synchronization.

## Not performed

- Arduino CLI/IDE compilation against the user's installed ESP32 core and library versions (Arduino CLI is not available in this build environment).
- Physical firmware upload to the user's XIAO.
- Live Android Chrome recording with M3.0.3 firmware.

The user's next step is physical upload and a short stationary acceptance recording.
