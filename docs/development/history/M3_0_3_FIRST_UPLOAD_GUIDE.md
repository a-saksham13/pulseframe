# M3.0.3 first upload and acceptance guide

M3.0.3 changes both the XIAO firmware and the PulseFrame website. Update both before testing. No wiring changes are required.

## 1. Wiring

Keep MAX30102 and GY-521 connected in parallel:

| XIAO ESP32-C3 | MAX30102 | GY-521 / MPU6050 |
|---|---|---|
| 3V3 | VIN/VCC | VCC |
| GND | GND | GND |
| D4 / SDA | SDA | SDA |
| D5 / SCL | SCL | SCL |

Power off USB before changing wiring. Do not connect 5 V to the sensor modules. Keep the IMU firmly attached to the glasses frame.

## 2. Arduino libraries

Confirm these are installed in Arduino IDE:

- SparkFun MAX3010x Pulse and Proximity Sensor Library
- NimBLE-Arduino 2.x
- Adafruit MPU6050
- Adafruit Unified Sensor
- Adafruit BusIO

Select `XIAO_ESP32C3`, choose the correct COM port, open `firmware/PulseFrame_ESP32C3/PulseFrame_ESP32C3.ino`, Verify and Upload.

The supplied project was statically checked, but it has not been compiled against every local Arduino core/library combination. If Verify fails, share the first compiler error and the installed library versions.

## 3. Expected Serial Monitor startup

Set Serial Monitor to 115200 baud. Expected messages include:

```text
PulseFrame M3.0.3 starting...
Initializing MAX30102 at 0x57...
MAX30102 initialized.
Initializing MPU6050 at 0x68...
MPU6050 initialized; IMU output set to 25 Hz.
Initializing BLE...
PulseFrame is advertising over BLE (PPG sync v1 enabled).
Sensors: MAX30102 + MPU6050
```

Serial Monitor displays startup and stream summaries. Live PPG and IMU samples travel over BLE.

## 4. Deploy the website

1. Replace the website `docs/` folder in the existing GitHub repository with the supplied M3.0.3 `docs/` folder.
2. Keep `.github/workflows/pages.yml` and GitHub Pages configured for GitHub Actions.
3. Commit and push to the deployment branch (`main` in the supplied workflow).
4. Wait for the Pages workflow to complete.
5. Open the HTTPS site in Chrome on Android. Reload the page; the service-worker cache is `pulseframe-static-v11-m3-0-3`.
6. Connect to `PulseFrame` over BLE.

## 5. First acceptance test: stationary

1. Secure the glasses and sensor. Start a new session while seated and stationary.
2. Keep the frame/head still for the first five seconds.
3. Allow the four-second motion feature window to warm up after calibration.
4. Record for 30–60 seconds.
5. Export the PPG CSV, IMU CSV and session JSON.

Expected nominal sample counts for a 30-second recording are approximately 3,000 PPG samples and 750 IMU samples, subject to actual duration, startup/stop timing and transmission gaps.

Check:

- MPU6050 reports `READY`.
- The session baseline is `CALIBRATED` if the first five seconds pass the stationary gate.
- Motion state settles toward `STATIONARY`.
- PPG rows have `MATCHED` or explicit non-match association statuses.
- Session metadata reports alignment coverage and mean/max association age.
- The IMU CSV contains acceleration, gyroscope, rolling motion features and motion state.

## 6. Motion experiment procedure

For every condition, begin the session with five stationary seconds. Start the activity only after the baseline interval:

1. Rest: remain still throughout.
2. Gentle head movement: after baseline, slowly turn left/right and look slightly up/down.
3. Walking: after baseline, walk slowly on a clear, level path only when the frame and all wiring are secured.
4. Recovery: remain still after the baseline period.

Use the app's activity-condition label to describe the intended protocol. The motion classifier output is a separate experimental estimate.

## 7. If session calibration is rejected

The first five seconds probably contained movement, the glasses were adjusted, or an IMU discontinuity occurred. The system uses the global fallback and marks `BASELINE_REJECTED`; it does not silently claim a personalized baseline. Repeat with a fresh session, keeping still during the first five seconds.

## 8. Interpretation limits

The PPG/IMU association is suitable for coarse motion correlation, not PTT. The offline replay's approximately 99.90% mean alignment coverage is not a substitute for the physical acceptance test. Motion labels are experimental and do not automatically invalidate PPG.
