# PulseFrame — M3.0.0 (Phase 3: PPG + IMU)

Affordable smart-eyewear research prototype using a Seeed XIAO ESP32-C3, MAX30102 PPG sensor, GY-521/MPU6050 IMU and an Android Chrome web dashboard over BLE.

## M3.0.0 highlights

- MAX30102 RED/IR acquisition remains at nominal 100 Hz.
- MPU6050 acceleration and angular-rate acquisition added at nominal 25 Hz.
- Both sensors share the XIAO ESP32-C3's single I2C bus: D4/SDA, D5/SCL, 3V3 and GND.
- Existing PPG BLE protocol v1 and START/STOP control are unchanged.
- New 20-byte IMU notification characteristic plus a separate read-only IMU hardware-status characteristic.
- Motion features: dynamic acceleration RMS, dynamic gyro RMS, experimental motion score and heuristic labels.
- App records raw IMU samples, sample gaps, activity condition and PPG/IMU context in IndexedDB.
- Motion labels are experimental and do not automatically invalidate PPG.
- Older PPG-only M2.5.x firmware remains usable; the dashboard displays IMU unavailable.

## Hardware

- Seeed Studio XIAO ESP32-C3
- MAX30102 module
- GY-521 / MPU6050 module
- Common 3V3 and GND; both sensors connected in parallel to D4/SDA and D5/SCL
- External antenna fitted to the XIAO for BLE testing

## Arduino libraries

Install through Arduino IDE Library Manager:

- SparkFun MAX3010x Pulse and Proximity Sensor Library
- NimBLE-Arduino 2.x
- Adafruit MPU6050
- Adafruit Unified Sensor
- Adafruit BusIO (dependency for the Adafruit sensor library)

Select `XIAO_ESP32C3` as the board. Open `firmware/PulseFrame_ESP32C3/PulseFrame_ESP32C3.ino`, upload it, then check Serial Monitor at 115200 baud. The serial output is for startup diagnostics; live sensor samples are sent to PulseFrame over BLE.

## Deploy the web dashboard

1. Replace the files in your existing GitHub repository with this release, preserving the directory structure and `.github/workflows/pages.yml`.
2. Keep GitHub Pages configured to deploy from the existing GitHub Actions workflow.
3. Push the changes to the deployment branch.
4. Wait for the Pages workflow to complete.
5. Open the HTTPS site in Chrome on Android and reload it. The service-worker cache name is `pulseframe-static-v8-m3-0-0`.
6. Connect to the `PulseFrame` BLE device. The dashboard reads the separate IMU status characteristic and shows whether the MPU6050 was detected.
7. Start a recording and choose its activity condition (rest, head movement, walking or recovery).

Existing IndexedDB sessions remain in the same database and object stores. New sessions store an `imuSamples` array inside existing chunk records; no database version change is required.

## Run automated tests

Requires Node.js 18+.

```bash
npm test
node --check docs/js/app.js
node --check docs/js/ble.js
node --check docs/js/motion.js
```

## Phase 3 experiment

Follow `docs/experiments/M3_PHASE3_PROTOCOL.md`. Recommended 60-second conditions are resting/stationary, gentle head movement, walking (only with a secure mount and safe surroundings), and recovery. Repeat conditions 2–3 times where practical. Keep sensor placement and frame mounting consistent.

## Data exports

Each session can export:

- PPG CSV, including optical validity and the nearest preceding motion context with its timing age.
- IMU CSV, including raw acceleration/gyro and derived motion features.
- Session JSON metadata and derived metrics.

The JSON backup retains the separate `samples` and `imuSamples` arrays within each IndexedDB chunk.

## Important limitations

- HR/SQI and activity labels are experimental and not clinically validated.
- Motion score is a rule-based engineering feature, not a medical metric or validated activity classification.
- High motion does not automatically invalidate PPG in this release; motion/PPG relationships must be established from labeled experiments first.
- The shared stream time origin supports coarse Phase 3 correlation only. It is not precision synchronization and must not be used to claim PTT accuracy.
- RED/IR ratio is not SpO2. No `R -> SpO2` calibration exists.
- Respiratory-rate estimates remain research outputs.

See `M3_0_0_RELEASE_NOTES.md`, `docs/hardware/M3_WIRING.md`, `docs/experiments/M3_PHASE3_PROTOCOL.md`, and `docs/protocol/ble-protocol-v1.md`.

## First M3 bench test

See [`M3_FIRST_UPLOAD_GUIDE.md`](./M3_FIRST_UPLOAD_GUIDE.md) for exact shared-bus wiring, Arduino library setup, upload steps, expected startup messages, troubleshooting and the Phase 3 experiment sequence. The combined sketch replaces the earlier standalone MPU6050 Serial Monitor sketch.
