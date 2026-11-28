# PulseFrame — M3.0.2

Affordable smart-eyewear research prototype using a Seeed XIAO ESP32-C3, MAX30102 reflective PPG sensor, GY-521/MPU6050 IMU and an Android Chrome web dashboard over BLE.

M3.0.2 completes the first motion-aware integration milestone by adding a project-wide resting fallback baseline, automatic per-session stationary calibration, coarser-but-explicit common-clock PPG/IMU association, and more appropriate motion states.

## M3.0.2 highlights

- MAX30102 RED/IR acquisition at nominal 100 Hz.
- MPU6050 3-axis acceleration and angular-rate acquisition at nominal 25 Hz.
- Both sensors share the XIAO ESP32-C3 I²C bus: D4/SDA, D5/SCL, 3V3 and GND.
- PPG v1 and IMU v1 BLE packet formats remain unchanged.
- New PPG stream-sync characteristic reports the first actual PPG sample's elapsed time on the same ESP32 clock used for IMU samples.
- Browser reads the sync characteristic after START as a fallback if the notification is missed.
- PPG samples are buffered until the sync offset is available; if sync fails, the raw data is retained with an explicit unaligned fallback status.
- Every session attempts a 5-second stationary IMU baseline calibration.
- Global fallback thresholds are seeded from the supplied Session 17 resting recording: 5.0 mg dynamic-acceleration RMS and 0.25 °/s dynamic-gyro RMS.
- Motion states: `CALIBRATING`, `WARMING_UP`, `STATIONARY`, `LOW_LEVEL_MOTION`, `GENERAL_MOTION`, `WALKING_LIKE`.
- A data gap during calibration restarts calibration; a later gap clears the rolling window but preserves the accepted baseline.
- App records raw IMU data, baseline acceptance/thresholds, PPG/IMU alignment status and nearest-sample timing residuals in IndexedDB.
- Motion labels remain experimental and do not automatically invalidate PPG.

## Why there are two baseline mechanisms

The four Phase-3 recordings are not all stationary. Session 17 is the resting reference. Sessions 18–20 contain head movement, walking and recovery, so using all four as one stationary baseline would incorrectly teach the classifier that movement is normal.

The global fallback was seeded from Session 17's stationary feature distribution (1-second dynamic-acceleration RMS p95 approximately 3.04 mg; dynamic-gyro RMS p95 approximately 0.132 °/s) and given conservative limits of 5.0 mg and 0.25 °/s. Each new recording then attempts a 5-second stationary calibration to account for frame mounting, orientation and individual stillness. If its 1-second block p90 exceeds 6 mg acceleration or 0.30 °/s gyro variation, the calibration is rejected and the global fallback is used.

**For every recording, keep the glasses/head still for the first 5 seconds.** For head-movement and walking experiments, start recording while stationary, wait for the baseline calibration period, then begin the activity.

These are project-specific engineering thresholds, not universal human constants or clinically validated activity thresholds.

## Hardware

- Seeed Studio XIAO ESP32-C3
- MAX30102 module
- GY-521 / MPU6050 module
- Shared 3V3, GND, SDA (D4) and SCL (D5)
- External antenna fitted to the XIAO for BLE testing

No new hardware is required relative to M3.0.0.

## Arduino libraries

Install through Arduino IDE Library Manager:

- SparkFun MAX3010x Pulse and Proximity Sensor Library
- NimBLE-Arduino 2.x
- Adafruit MPU6050
- Adafruit Unified Sensor
- Adafruit BusIO

Select `XIAO_ESP32C3`, open `firmware/PulseFrame_ESP32C3/PulseFrame_ESP32C3.ino`, upload and inspect Serial Monitor at 115200 baud. Serial output is for startup diagnostics; live PPG and IMU samples are sent over BLE.

## Deploy the web dashboard

1. Replace the files in your existing GitHub repository with this release, preserving the folder structure and `.github/workflows/pages.yml`.
2. Keep GitHub Pages configured to deploy from the existing GitHub Actions workflow.
3. Push the changes to `main` and wait for the Pages workflow to complete.
4. Open the HTTPS site in Chrome on Android and reload it. The service-worker cache name is `pulseframe-static-v10-m3-0-2`.
5. Connect to the `PulseFrame` BLE device. Confirm the MPU6050 status is `READY`.
6. Start a recording. M3.0.2 subscribes to the sync characteristic before START and waits briefly for a sync notification/read-back.

Existing IndexedDB sessions and object stores are retained; there is no database schema version change.

## Run automated tests

Requires Node.js 18+.

```bash
npm test
node --check docs/js/app.js
node --check docs/js/ble.js
node --check docs/js/motion.js
node analysis/replay_phase3_sessions.mjs <folder-containing-pulseframe_finger_17_imu.csv-through-20_imu.csv>
```

## Phase 3 experiments

Keep still for the first 5 seconds of every recording to allow session baseline calibration; then begin the selected activity. Follow `docs/experiments/M3_PHASE3_PROTOCOL.md`. Conditions are rest, gentle head movement, walking and recovery. Start every recording with 5 stationary seconds for calibration. Repeat each condition 2–3 times where practical. Keep sensor placement, frame mounting and orientation consistent.

## Data exports

Each session can export:

- PPG CSV, including raw RED/IR, optical validity, stream-relative time, PPG/IMU association and signed timing residual.
- IMU CSV, including raw acceleration/gyro, shared-clock elapsed time, rolling features, motion state and calibration limits.
- Session JSON metadata, alignment status/coverage, baseline calibration and derived metrics.

## Important limitations

- Motion classification and score are experimental heuristics, not validated activity recognition.
- Global fallback thresholds were derived from one resting recording and are not universal constants. Per-session calibration is preferred when accepted.
- Head movement and recovery overlap in this small dataset and are grouped as `LOW_LEVEL_MOTION`; the software does not claim to distinguish them.
- High motion does not automatically invalidate PPG; this relationship must first be studied using aligned recordings.
- The sync design uses the first PPG FIFO sample's read timestamp plus nominal 100 Hz sample-index timing. It supports coarse Phase-3 correlation only and is not suitable for PTT claims.
- HR/SQI, respiratory estimates and RED/IR ratio remain experimental. No calibrated SpO₂ percentage is produced.
- Automated tests and offline replay do not replace a physical XIAO/Android verification.

## Release notes

See `M3_0_2_RELEASE_NOTES.md`, `M3_0_2_BASELINE_AND_CLASSIFIER.md`, `M3_0_2_TEST_RESULTS.md`, `M3_0_2_DEPLOYMENT.md`, `M3_0_2_FIRST_UPLOAD_GUIDE.md`, `docs/protocol/ble-protocol-v1.md`, `docs/hardware/M3_WIRING.md` and `docs/experiments/M3_PHASE3_PROTOCOL.md`.
