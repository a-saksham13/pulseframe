# PulseFrame M3.0.2 — first integrated upload guide

M3.0.2 requires updating both the firmware and the matching GitHub Pages website. It adds explicit PPG/IMU stream-clock sync and the session-calibrated motion classifier.

## 1. Check wiring

Power off before wiring. Both sensors share the XIAO ESP32-C3 I²C bus:

| XIAO | MAX30102 | GY-521 / MPU6050 |
|---|---|---|
| 3V3 | VIN/VCC | VCC |
| GND | GND | GND |
| D4 / SDA | SDA | SDA |
| D5 / SCL | SCL | SCL |

Expected addresses: MAX30102 `0x57`, MPU6050 `0x68`. Leave AD0 LOW/default and INT/XDA/XCL unconnected. Use USB power for initial tests; leave the LiPo/charger disconnected.

## 2. Arduino IDE libraries

Install/verify:

- SparkFun MAX3010x Pulse and Proximity Sensor Library
- NimBLE-Arduino 2.x
- Adafruit MPU6050
- Adafruit Unified Sensor
- Adafruit BusIO

Select `XIAO ESP32C3` and the correct COM port. Open `firmware/PulseFrame_ESP32C3/PulseFrame_ESP32C3.ino`, Verify and Upload.

## 3. Expected Serial Monitor

Set baud rate to 115200. Expected startup:

```text
PulseFrame M3.0.2 starting...
Initializing MAX30102 at 0x57...
MAX30102 initialized.
Initializing MPU6050 at 0x68...
MPU6050 initialized; IMU output set to 25 Hz.
Initializing BLE...
PulseFrame is advertising over BLE (PPG sync v1 enabled).
Sensors: MAX30102 + MPU6050
Connect from the PulseFrame web dashboard.
```

During a recording, the firmware prints start/stop diagnostics. Live samples are sent over BLE, not continuously printed to Serial Monitor.

## 4. Deploy the website

1. Replace your GitHub repository files with this release, preserving `.github/workflows/pages.yml`.
2. Keep Pages deploying from GitHub Actions.
3. Commit and push to `main`.
4. Wait for deployment.
5. Reload the HTTPS site in Chrome on Android. The service-worker cache is `pulseframe-static-v10-m3-0-2`.
6. Connect to `PulseFrame`.

## 5. First recording — stationary baseline

1. Secure both sensor boards and wires. The MPU6050 must move rigidly with the glasses frame.
2. Choose the PPG location and activity-condition label.
3. Start recording while stationary.
4. Keep the head/glasses still for the first **5 seconds**. The motion card should show `CALIBRATING` with progress increasing.
5. Once the baseline is accepted, the card should show `STATIONARY`. If it says baseline rejected, the first five seconds were too active; the firmware/app will use global fallback thresholds.
6. Continue recording for about 30 seconds.
7. Stop and inspect the session detail.

Expected nominal counts over 30 seconds: approximately 3,000 PPG samples and 750 IMU samples. Alignment should show `firmware_shared_stream_clock_v1` and ideally close to 100% coverage.

## 6. Motion experiments

For each condition, start with 5 still seconds before beginning the activity:

- Rest: remain still.
- Head movement: slowly turn left/right and look slightly up/down.
- Walking: only after securing the hardware, walk slowly on a clear level path.
- Recovery: start after movement and remain still.

Motion state is experimental and does not automatically reject PPG.

## 7. Troubleshooting

- `IMU NOT FOUND`: check GY-521 VCC/GND and shared SDA/SCL; firmware expects 0x68.
- `BASELINE_REJECTED`: begin another recording while stationary for the first 5 seconds. The session continues with global fallback limits if rejected.
- `sync_missing_fallback_zero`: raw data is preserved, but PPG/IMU timing cannot be trusted for that session. Check that the website and firmware are both M3.0.2 and that the PPG-sync characteristic is present.
- Low alignment coverage: inspect IMU sample gaps and whether the motion history is being received at approximately 25 Hz.

The common ESP32 clock is only for coarse Phase-3 motion/PPG correlation. It is not precision synchronization and must not be used for PTT.
