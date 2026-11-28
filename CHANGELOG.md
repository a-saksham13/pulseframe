# Changelog

## M3.0.2 — session-calibrated motion and shared-clock alignment

- Added a Session-17-seeded global fallback baseline and automatic 5-second per-session stationary calibration.
- Added calibration acceptance/rejection, robust median/MAD limits, fallback diagnostics and calibration restart after an IMU gap during calibration.
- Replaced coarse previous motion labels with `STATIONARY`, `LOW_LEVEL_MOTION`, `GENERAL_MOTION` and `WALKING_LIKE` (plus calibration/warm-up states).
- Added PPG stream-sync BLE characteristic with first PPG sample elapsed time on the ESP32 stream clock; characteristic supports notification and read-back recovery.
- Added browser sync wait/read-back, pre-sync PPG buffering and explicit unaligned fallback status.
- Corrected PPG/IMU association to use a shared stream clock and nearest IMU feature within 120 ms; records signed residual and alignment coverage.
- Added baseline and alignment details to session metadata, history detail and CSV exports.
- Added replay script and four-session M3.0.2 motion analysis.

## M3.0.1

- Fixed one-sample IMU BLE notification handling and empty motion exports.
- Added IMU status display and notification diagnostics.

## M3.0.0

- Integrated MAX30102 PPG and MPU6050 IMU acquisition and BLE streaming.
