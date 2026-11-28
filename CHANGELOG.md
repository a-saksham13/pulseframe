# Changelog

## M3.0.3

- Corrected PPG/IMU nearest-sample association by deferring PPG rows/metrics until a future IMU timestamp is available, then searching retained history in both directions.
- Added 22 ms future-bracket wait, 250 ms timeout, ±65 ms acceptance tolerance and explicit association status/age metrics.
- Preserved IMU timestamp history across short gaps while resetting the rolling motion window.
- Updated session calibration acceptance gyro p90 limit to 0.55 °/s.
- Updated global fallback to 5.0 mg acceleration RMS / 0.85 °/s gyro RMS, based on supplied stationary sessions 17, 25 and 29.
- Retained session-specific median/MAD adaptation.
- Removed duplicate firmware stream-start call and drain MAX30102 FIFO on STOP.
- Updated service-worker cache to `pulseframe-static-v11-m3-0-3`.
- Added deferred-association and firmware contract regression tests.

## M3.0.2

- Added shared-clock PPG stream-sync characteristic.
- Added session-adaptive IMU baseline and motion-state classification.

## M3.0.1

- Fixed IMU single-sample notification decoding in the browser.

## M2.5.x

- PPG processing, contact quality gating, BLE streaming, session history and analytics foundations.
