# PulseFrame M3.0.0 — Phase 3 IMU integration

## Summary

M3.0.0 adds the GY-521 / MPU6050 to the existing MAX30102 + XIAO ESP32-C3 platform. The sensors share the XIAO's single I2C bus. The existing PPG BLE protocol v1 and control command remain unchanged; an additive IMU notification characteristic and a read-only IMU hardware-status characteristic are introduced.

## Firmware changes

- Initialize MAX30102 and MPU6050 on `Wire` using D4/SDA and D5/SCL.
- Continue to require MAX30102 for PPG operation.
- Treat MPU6050 as optional: if it is not detected, firmware advertises `NO_IMU` and continues in PPG-only mode.
- Configure MPU6050 to ±4 g, ±500 °/s and 10 Hz digital low-pass bandwidth.
- Schedule IMU acquisition and notification at nominal 25 Hz while PPG remains 100 Hz.
- Transmit acceleration in milli-g and angular rate in 0.1 °/s.
- Preserve PPG characteristic UUID, packet format and START/STOP commands.
- Add read-only IMU status characteristic to distinguish hardware presence from the existence of a GATT characteristic.

## Website changes

- Subscribe to the additive IMU characteristic when available.
- Decode and store raw IMU samples.
- Display motion state, motion score, dynamic acceleration RMS and dynamic gyro RMS.
- Detect elapsed-time gaps, duplicates and invalid IMU samples.
- Store IMU samples in the same IndexedDB chunk records as PPG samples; no database version change is needed.
- Associate each PPG sample with the latest nearby IMU feature and an age field for coarse analysis.
- Add activity-condition labels (rest, head movement, walking, recovery, other) to each session.
- Expand session details and exports with IMU and motion summaries.

## Motion processing

The initial classifier is a transparent 4-second-window heuristic at nominal 25 Hz. It calculates dynamic acceleration and angular-rate RMS and checks periodicity of acceleration magnitude for a walking-like pattern. These states are exploratory labels, not validated activity recognition. Motion does not automatically invalidate PPG in this release.

## Compatibility

- Existing M2.5.x firmware without an IMU characteristic remains usable in PPG-only mode.
- Existing BLE PPG v1 packets remain unchanged.
- Existing IndexedDB database version and object stores remain unchanged.
- No SpO2 calibration or blood-pressure output is introduced.

## Validation performed in this package

- JavaScript syntax checks.
- Existing PPG/contact/session regression suites.
- IMU packet decoding, fixed-point units, optional-IMU status decoding and PPG packet compatibility tests.
- Synthetic stationary, walking-like and head-movement-like motion tests.
- HTML element ID and service-worker asset checks.

The Arduino firmware source was statically reviewed, but it has not been compiled or exercised on the physical board in this build environment (no Arduino CLI/PlatformIO toolchain is installed here). Compile and bench-test it in Arduino IDE before relying on the combined hardware stream. JavaScript syntax, browser assets and automated JS tests were run in this environment.

## First upload guide

See `M3_FIRST_UPLOAD_GUIDE.md` for the step-by-step wiring, Arduino IDE setup, upload, expected Serial Monitor messages, bench acceptance test and Phase 3 protocol.
