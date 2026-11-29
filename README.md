# PulseFrame M3.0.4

Affordable smart-eyewear research prototype using a Seeed XIAO ESP32-C3, MAX30102 reflective PPG sensor, GY-521/MPU6050 IMU and an Android Chrome web dashboard over BLE.

M3.0.4 is a browser-side motion-calibration refinement based on four new nose-mounted Phase-3 recordings (rest, gentle head movement, walking and recovery). It retains the M3.0.3 firmware/BLE protocol and improves baseline acceptance using both motion magnitude and block-to-block consistency.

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

## M3.0.4 highlights

- Five-second session-specific stationary baseline calibration.
- Calibration checks acceleration p90 <= 20 mg, gyro p90 <= 2.2 °/s, acceleration MAD <= 3 mg and gyro MAD <= 0.25 °/s across five one-second blocks.
- Accepted sessions use their own median/MAD; the prototype-specific fallback is 20 mg acceleration RMS and 2.0 °/s gyro RMS.
- Motion states: `CALIBRATING`, `WARMING_UP`, `STATIONARY`, `LOW_LEVEL_MOTION`, `GENERAL_MOTION`, `WALKING_LIKE`.
- Deferred nearest-time PPG/IMU association: wait for a future IMU bracket, then search both past and future IMU history; accept only within ±65 ms.
- Explicit association status and signed/absolute timing residuals in exported PPG data.
- Preserve IMU time history across short data gaps while resetting motion feature windows.
- Drain the MAX30102 FIFO before ending a recording (firmware M3.0.3).
- No BLE UUID or packet-layout changes. M3.0.4 is website-only; existing M3.0.3 firmware remains compatible.

## Firmware

For an existing M3.0.3 installation, **do not reflash**: the firmware and BLE protocol are unchanged in M3.0.4. For a fresh hardware setup, use the M3.0.3 firmware included in `firmware/` and install these Arduino IDE libraries:

- SparkFun MAX3010x Pulse and Proximity Sensor Library
- NimBLE-Arduino 2.x
- Adafruit MPU6050
- Adafruit Unified Sensor
- Adafruit BusIO

Open `firmware/PulseFrame_ESP32C3/PulseFrame_ESP32C3.ino`, select `XIAO_ESP32C3`, choose the COM port, Verify and Upload. Serial Monitor: 115200 baud. See `M3_0_3_FIRST_UPLOAD_GUIDE.md`.

The firmware includes:

```text
PulseFrame M3.0.3 starting... (firmware unchanged in M3.0.4)
Initializing MAX30102 at 0x57...
MAX30102 initialized.
Initializing MPU6050 at 0x68...
MPU6050 initialized; IMU output set to 25 Hz.
```

## Deploy website

1. Replace the `docs/` directory in your existing GitHub repository with the supplied M3.0.4 `docs/` directory.
2. Preserve `.github/workflows/pages.yml` and GitHub Pages' GitHub Actions deployment.
3. Push to `main` and wait for deployment.
4. Open the HTTPS site in Chrome on Android and reload.
5. Service-worker cache: `pulseframe-static-v12-m3-0-4`.
6. Connect to the existing `PulseFrame` BLE device.

See `M3_0_4_DEPLOYMENT.md`. No firmware or wiring change is required.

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
node analysis/phase3_m3_0_4_replay.mjs <folder-with-session-34-through-37-csvs> analysis/phase3_m3_0_4_replay.csv
```

The automated tests check packet decoding, processor/session behaviour, contact quality, motion calibration/classification, deferred association helpers and static firmware/app protocol contracts. They do not compile the Arduino firmware or replace physical testing.

## Replay results

The supplied Sessions 25–32 were replayed with M3.0.3. The latest nose Sessions 34–37 were replayed with the M3.0.4 motion processor. Results and summary CSVs are `analysis/phase3_m3_0_4_replay.csv` and `analysis/phase3_m3_0_4_summary.csv`, with plots in `analysis/phase3_m3_0_4_motion_states.png` and `analysis/phase3_m3_0_4_data_quality.png`. The student-project completion assessment is in `M3_0_4_PHASE3_COMPLETION_REPORT.md`.

The deferred nearest-neighbour association was exercised in live M3.0.3 recordings. M3.0.4 changes only browser motion-baseline calibration; no firmware update is required.

## Important limitations

- Motion labels and scores are experimental heuristics, not validated activity recognition.
- Global fallback thresholds are engineering starting values for this prototype and wearer, not population norms. Session calibration is preferred.
- If the first five seconds contain movement, calibration is rejected and global fallback is used.
- High motion does not automatically invalidate PPG; the motion/quality relationship must be evaluated empirically.
- PPG/IMU association is coarse Phase-3 correlation only. It is not suitable for PTT.
- HR, SQI and respiratory estimates remain experimental. RED/IR ratio is not calibrated SpO₂.
- Automated tests and offline replay do not replace a physical XIAO/Android acceptance test.


## M3.0.4 Phase-3 replay

The four latest nose sessions were replayed through the updated JavaScript `MotionProcessor`. Session 34 (rest) and Session 37 (recovery) passed baseline calibration; Session 35 (head movement) and Session 36 (walking) were correctly rejected as active calibration windows and used the prototype fallback. After warm-up, rest and recovery were predominantly `STATIONARY`, head movement was predominantly `GENERAL_MOTION`, and walking was predominantly `WALKING_LIKE`. See `M3_0_4_PHASE3_COMPLETION_REPORT.md` and `analysis/phase3_m3_0_4_summary.csv`.

M3.0.4 is a website-only update. The firmware remains M3.0.3 and the BLE protocol is unchanged.
