# M3.0.0 test results

## Passed in this build environment

- `npm test`: all existing PPG/session/contact tests and new M3 IMU/motion tests passed.
- IMU v1 packet decoding: signed acceleration/gyro fields and elapsed timestamp.
- IMU status characteristic decoding: `IMU_READY`, `NO_IMU`, and unknown status handling.
- Existing PPG v1 packet decoding remains unchanged.
- Synthetic REST_LIKE, WALKING_LIKE and HEAD_MOVEMENT_LIKE motion streams passed.
- Duplicate/stale IMU timestamps are rejected.
- Motion rolling history remains bounded to 4 seconds at 25 Hz.
- Firmware static contract test checks the shared I2C pins, sensor initialization, expected UUIDs, rates, MPU settings, optional-IMU fallback and unit conversion functions.
- `node --check` passed for app.js, ble.js, motion.js, processor.js, contact-monitor.js and session-validation.js.
- HTML audit: no duplicate element IDs and no missing IDs referenced by app.js.
- Service-worker audit: all precached assets exist.

## Not verified here

- Arduino firmware has not been compiled with the user's installed ESP32/NimBLE/SparkFun/Adafruit library versions because this build environment does not have Arduino CLI or PlatformIO installed.
- BLE radio throughput and notification loss have not been measured on the physical XIAO.
- MPU6050/PPG shared-bus operation has not been physically bench-tested in this environment.
- Motion-state thresholds have only been checked against synthetic test streams; they are not validated activity recognition.

The first local acceptance test must therefore be: compile/upload the integrated sketch, confirm both sensors initialize, connect PulseFrame, and verify that PPG and IMU sample counts increase during a 30-second resting recording.
