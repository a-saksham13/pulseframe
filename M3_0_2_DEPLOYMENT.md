# Deploy PulseFrame M3.0.2

M3.0.2 changes both the ESP32 firmware and the website. **Reflash the XIAO and deploy the matching website.** Existing IndexedDB history is retained because the database name and schema version are unchanged.

## 1. Update firmware

1. Disconnect USB before changing wiring.
2. Keep MAX30102 and GY-521 wired in parallel: 3V3, GND, D4/SDA, D5/SCL.
3. Confirm Arduino libraries: SparkFun MAX3010x, NimBLE-Arduino 2.x, Adafruit MPU6050, Adafruit Unified Sensor and Adafruit BusIO.
4. Open `firmware/PulseFrame_ESP32C3/PulseFrame_ESP32C3.ino`.
5. Select XIAO ESP32C3 and the correct COM port.
6. Verify and Upload.
7. Open Serial Monitor at 115200 baud.

Expected startup:

```text
PulseFrame M3.0.2 starting...
Initializing MAX30102 at 0x57...
MAX30102 initialized.
Initializing MPU6050 at 0x68...
MPU6050 initialized; IMU output set to 25 Hz.
Initializing BLE...
PulseFrame is advertising over BLE (PPG sync v1 enabled).
Sensors: MAX30102 + MPU6050
```

## 2. Deploy website

1. Replace your GitHub repository contents with this release, preserving `.github/workflows/pages.yml`.
2. Keep GitHub Pages set to deploy from GitHub Actions.
3. Push to `main` and wait for deployment.
4. Open the HTTPS GitHub Pages URL in Chrome on Android and reload.
5. The service-worker cache is `pulseframe-static-v10-m3-0-2`.
6. Connect to PulseFrame. Start a short recording and keep still for the first five seconds.

## 3. First acceptance test

Record 30 seconds while the glasses rest stationary on a desk (or worn while sitting still). Expect approximately:

- 3,000 PPG samples.
- 750 IMU samples.
- Session baseline status `CALIBRATED` if the first 5 seconds pass the stationary checks.
- PPG/IMU alignment status `firmware_shared_stream_clock_v1`.
- Alignment coverage ideally near 100%, subject to notification gaps and the 120 ms association tolerance.
- Motion state `STATIONARY` after the calibration and rolling-window warm-up.

Then repeat with 30–60 seconds of gentle head movement, keeping the first five seconds still. Expect a `LOW_LEVEL_MOTION` state if movement exceeds baseline. Walking should produce `WALKING_LIKE` when periodicity and amplitude criteria are met.

## 4. If alignment is unavailable

If the sync notification/read-back is not received, the recording is retained with `sync_missing_fallback_zero`. Do not treat its PPG/IMU associations as time-aligned. Save the session export and report the alignment status, sync notification count and IMU sample count.

## 5. Automated checks

```bash
npm test
node --check docs/js/app.js
node --check docs/js/ble.js
node --check docs/js/motion.js
```

The static firmware test verifies the sync characteristic and packet contract. It does not replace compiling with the user's local Arduino core/libraries or the physical Android/XIAO acceptance test.
