# PulseFrame M3.0.3

Affordable smart-eyewear research prototype using a Seeed XIAO ESP32-C3, MAX30102 reflective PPG sensor, GY-521/MPU6050 IMU and an Android Chrome web dashboard over BLE.

M3.0.3 refines Phase 3 using the eight supplied M3.0.2 recordings. It improves the resting-baseline gate, adapts motion thresholds per session, defers PPG/IMU association to avoid past-only BLE event matching, and drains the MAX30102 FIFO at recording stop.

## Hardware

- Seeed Studio XIAO ESP32-C3
- MAX30102 PPG breakout
- GY-521 / MPU6050 IMU breakout
- Shared 3.3 V, GND, SDA (D4) and SCL (D5)
- External antenna connected to the XIAO for BLE

No additional hardware or wiring change is required relative to M3.0.2.

## Current architecture

- MAX30102: nominal 100 Hz, RED + IR.
- MPU6050: nominal 25 Hz, 3-axis acceleration and angular rate.
- Transport: BLE GATT notifications.
- Receiver: PulseFrame web dashboard using Web Bluetooth in Chrome on Android.
- Storage: IndexedDB on the phone/browser origin; CSV and JSON exports.
- Processing: browser-side PPG and motion processing; Python tools for offline analysis and replay.

## M3.0.3 highlights

- Five-second session-specific stationary baseline calibration.
- Calibration limits: acceleration p90 <= 6 mg and gyro p90 <= 0.55 °/s across five one-second blocks.
- Session-adaptive stationary limits from median/MAD.
- Global fallback limits: 5.0 mg acceleration RMS and 0.85 °/s gyro RMS, seeded from the supplied stationary Sessions 17, 25 and 29.
- Motion states: `CALIBRATING`, `WARMING_UP`, `STATIONARY`, `LOW_LEVEL_MOTION`, `GENERAL_MOTION`, `WALKING_LIKE`.
- Deferred nearest-time PPG/IMU association: wait for a future IMU bracket, then search both past and future IMU history; accept only within ±65 ms.
- Explicit association status and signed/absolute timing residuals in exported PPG data.
- Preserve IMU time history across short data gaps while resetting motion feature windows.
- Drain the MAX30102 FIFO before ending a recording.
- No BLE UUID or packet-layout changes from M3.0.2.

## Upload firmware

Install these Arduino IDE libraries:

- SparkFun MAX3010x Pulse and Proximity Sensor Library
- NimBLE-Arduino 2.x
- Adafruit MPU6050
- Adafruit Unified Sensor
- Adafruit BusIO

Open `firmware/PulseFrame_ESP32C3/PulseFrame_ESP32C3.ino`, select `XIAO_ESP32C3`, choose the COM port, Verify and Upload. Serial Monitor: 115200 baud. See `M3_0_3_FIRST_UPLOAD_GUIDE.md`.

The firmware includes:

```text
PulseFrame M3.0.3 starting...
Initializing MAX30102 at 0x57...
MAX30102 initialized.
Initializing MPU6050 at 0x68...
MPU6050 initialized; IMU output set to 25 Hz.
```

## Deploy website

1. Replace the contents of your existing GitHub repository with this release, preserving `.github/workflows/pages.yml`.
2. Keep GitHub Pages configured to deploy using GitHub Actions.
3. Push to `main` and wait for deployment.
4. Open the HTTPS site in Chrome on Android and reload.
5. Service-worker cache: `pulseframe-static-v11-m3-0-3`.
6. Connect to the `PulseFrame` BLE device.

See `M3_0_3_DEPLOYMENT.md`.

## First test

Start a new recording while stationary and keep the glasses/head still for the first five seconds. Allow the four-second motion window to warm up, then check:

- MPU6050 status is `READY`.
- Baseline status is `CALIBRATED` if the initial stationary gate passes.
- Motion state settles toward `STATIONARY`.
- PPG sample rows receive `MATCHED` or explicit non-match statuses.
- PPG/IMU alignment coverage and timing residuals appear in session metadata.
- IMU CSV contains raw axes and calculated motion features.

For head-movement and walking sessions, begin the recording while stationary and start the activity only after the calibration period.

## Tests

Requires Node.js 18+.

```bash
npm test
node --check docs/js/app.js
node --check docs/js/ble.js
node --check docs/js/motion.js
node analysis/phase3_m3_0_3/replay_m3_0_3.mjs <folder-with-session-25-through-32-csvs> analysis/phase3_m3_0_3/replay-output
```

The automated tests check packet decoding, processor/session behaviour, contact quality, motion calibration/classification, deferred association helpers and static firmware/app protocol contracts. They do not compile the Arduino firmware or replace physical testing.

## Replay results

The supplied Sessions 25–32 were replayed with the updated JavaScript motion processor. Results and diagnostic plots are in `analysis/phase3_m3_0_3/`. Key findings are documented in `M3_0_3_PHASE3_REPLAY_SUMMARY.md`.

The reported offline nearest-neighbour alignment is calculated against the complete stored IMU stream. It estimates the result expected from deferred association, but is not a live M3.0.3 measurement.

## Important limitations

- Motion labels and scores are experimental heuristics, not validated activity recognition.
- Global fallback thresholds are engineering starting values from a small set of resting recordings, not population norms. Session calibration is preferred.
- If the first five seconds contain movement, calibration is rejected and global fallback is used.
- High motion does not automatically invalidate PPG; the motion/quality relationship must be evaluated empirically.
- PPG/IMU association is coarse Phase-3 correlation only. It is not suitable for PTT.
- HR, SQI and respiratory estimates remain experimental. RED/IR ratio is not calibrated SpO₂.
- Automated tests and offline replay do not replace a physical XIAO/Android acceptance test.
