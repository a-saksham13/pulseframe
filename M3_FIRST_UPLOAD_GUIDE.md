# PulseFrame M3.0.0 — first upload and bench-test guide

This release replaces the standalone MPU6050 Serial Monitor sketch with one combined MAX30102 + MPU6050 + BLE firmware.

## 1. Wiring (power disconnected while rewiring)

Both sensors share the XIAO ESP32-C3 I2C bus:

| XIAO ESP32-C3 | MAX30102 | GY-521 / MPU6050 |
|---|---|---|
| 3V3 | VIN / VCC | VCC |
| GND | GND | GND |
| D4 / SDA | SDA | SDA |
| D5 / SCL | SCL | SCL |

GY-521 pins not used: leave AD0 at its default LOW state (firmware expects address `0x68`); leave INT, XDA and XCL unconnected. Expected 7-bit addresses are MAX30102 `0x57` and MPU6050 `0x68`.

Use 3.3 V, not 5 V. Keep the I2C wires short for the first test. Secure the GY-521 firmly to the glasses frame before any movement test. Do not wear the prototype while wires, solder joints or boards are loose. Use USB power for the first bench test; leave the LiPo/charger disconnected.

## 2. Arduino IDE libraries

Install / verify these libraries in Library Manager:

- SparkFun MAX3010x Pulse and Proximity Sensor Library
- NimBLE-Arduino **2.x**
- Adafruit MPU6050
- Adafruit Unified Sensor
- Adafruit BusIO (dependency)

The Adafruit MPU6050 library reports acceleration in m/s² and angular rate in rad/s. The integrated firmware converts these to milli-g and 0.1 degrees/second for BLE transport.

## 3. Upload the integrated firmware

1. Disconnect USB before changing any wiring.
2. Confirm the two sensor boards are wired in parallel as above.
3. Connect the XIAO to the laptop by USB-C.
4. In Arduino IDE, select **XIAO ESP32C3** and the correct COM port.
5. Open `firmware/PulseFrame_ESP32C3/PulseFrame_ESP32C3.ino`.
6. Verify, then Upload.
7. Open Serial Monitor at **115200 baud**.

Expected startup messages include:

```text
PulseFrame M3.0.0 starting...
Initializing MAX30102 at 0x57...
MAX30102 initialized.
Initializing MPU6050 at 0x68...
MPU6050 initialized; IMU output set to 25 Hz.
Initializing BLE...
PulseFrame is advertising over BLE.
Sensors: MAX30102 + MPU6050
```

The integrated sketch does not continuously print sensor samples to Serial Monitor. Serial is used for startup and diagnostic messages; PPG and IMU data are streamed to the PulseFrame website over BLE.

The older standalone MPU6050 sketch should no longer be uploaded for normal operation. It is useful only as an independent sensor diagnostic.

### If initialization fails

- **MAX30102 not detected:** recheck its VIN/VCC, GND, SDA and SCL connections.
- **MPU6050 not detected:** check GY-521 VCC, GND, shared SDA/SCL and AD0. Firmware currently expects address `0x68` (AD0 LOW).
- **MPU6050 not detected but MAX30102 works:** firmware intentionally stays in PPG-only mode; the website should show IMU unavailable.
- **Both sensors work separately but not together:** disconnect USB, inspect SDA/SCL wiring and the breakout-board pull-ups, then try again. Do not change the I2C address or add a multiplexer: these two devices have different addresses on one bus.

## 4. Deploy the matching website

The M3 website knows about the additive IMU characteristic. Update the GitHub Pages repository using the `docs/` and workflow files from this release, preserving `.github/workflows/pages.yml`. Keep Pages configured to deploy from GitHub Actions. Push to `main` and wait for the deployment to finish.

Open the HTTPS GitHub Pages URL in Chrome on Android. Reload the page after deployment so the M3 service-worker cache is installed. Connect to `PulseFrame` and confirm the IMU card says `READY`.

No separate mobile app is needed. No change to the original PPG characteristic UUID or PPG packet format was made.

## 5. First bench acceptance test

Before wearing the frame, set it on a stable desk and record for 30 seconds:

- PPG samples: approximately 3,000 at nominal 100 Hz.
- IMU samples: approximately 750 at nominal 25 Hz.
- IMU state: after the 2-second warm-up, usually `REST_LIKE` on a stationary, vibration-free desk.
- Missing/duplicate IMU samples: ideally zero.

Counts are approximate because they depend on sensor timing, BLE connection behaviour and notification delivery. Check that both counts increase and that acceleration/gyro charts show data.

## 6. Phase 3 experiment

After the bench test succeeds, use the nose PPG location and keep the GY-521 orientation fixed on the glasses frame. Select the activity-condition label before each recording.

| Session | App activity label | Duration | Procedure |
|---|---|---:|---|
| A | Resting / stationary | 60 s | Sit still; frame stationary |
| B | Gentle head movement | 60 s | Slowly turn left/right and look slightly up/down |
| C | Walking | 60 s | Only on a clear, level path with all hardware securely mounted |
| D | Recovery after movement | 60–120 s | Sit still and let the signal settle |

Repeat conditions 2–3 times if practical. Keep sensor contact and frame fit consistent. Do not force movement or continue if uncomfortable.

After each recording, inspect:

- PPG and IMU sample counts and missing-sample counts.
- Motion score and heuristic motion state.
- PPG SQI, detector agreement and reportable-HR-window coverage.
- Optical contact-loss and weak-channel events.
- Whether PPG quality improves during recovery.

## 7. Interpretation limits

- The IMU classifier is a rule-based engineering heuristic, not validated activity recognition.
- A user-selected activity condition is the experiment label; the classifier output is a separate estimate.
- High motion does not automatically invalidate PPG in this release. First examine the measured relationship between motion and PPG quality.
- The two streams share an approximate stream-start time origin, but this is not precision synchronization and must not be used for PTT.
- HR, SQI and respiratory estimates remain experimental. RED/IR ratio is not calibrated SpO₂.
