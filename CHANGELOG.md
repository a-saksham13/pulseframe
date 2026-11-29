# Changelog

## 4.0.0 — 2026-11-29

### Application
- Reworked the browser interface into Overview, History, Insights and Settings views.
- Removed sensor-location, activity-condition and breathing-protocol input from the end-user workflow; the current hardware uses a fixed eyewear mount and motion is inferred from the IMU.
- Replaced low-level live/debug panels with pulse, exploratory breathing, signal quality, optical contact, movement and pulse-trend views.
- Removed the uncalibrated RED/IR ratio from the end-user UI; no SpO₂ percentage is presented.
- Simplified per-session history and insight summaries.

### Local data
- Added configurable raw-sample retention (3, 7, 14 or 30 days; default 7 days), preserving session metadata and derived metric windows after raw chunks expire.
- Added storage-usage reporting and a user-initiated request for persistent browser storage.
- Added versioned JSON backup and validated restore, including compatibility for legacy unversioned PulseFrame backups; backups taken during a session flush queued samples first.
- Added session-level raw-data save status and a clear warning after IndexedDB write failure; retention is applied immediately after backup restore.
- Added a still-period pulse insight when quality-qualified PPG windows have a matched stationary IMU state.

### Repository
- Added architecture, hardware, signal-processing, data-management, experimental-evaluation and limitations documentation.
- Added a Node.js CI workflow and refreshed the public README with aggregate experimental plots.
- Excluded individual raw physiological recordings and per-recording private analysis outputs from the public release.

### Explicitly not implemented
- ESP32 offline flash logging, BLE replay and phone acknowledgement are not part of this release. The firmware continues to stop streaming on BLE disconnect; see `docs/research/DATA_MANAGEMENT.md`.
- No Arduino build or new physical-device acceptance test is claimed.

## M3.0.4 processing baseline

- Updated five-second stationary calibration gate using acceleration/gyro p90 and block-to-block MAD.
- Retained the M3.0.3 firmware and BLE protocol without packet or UUID changes.
- Replayed four short nose-mounted motion sessions through the JavaScript motion processor.

## M3.0.3 firmware and BLE

- Added PPG first-sample stream-sync timestamp sharing the ESP32 elapsed-time clock with IMU samples.
- Added deferred nearest-timestamp PPG/IMU association, 22 ms future-bracket wait and ±65 ms tolerance.
- Preserved timestamp history across short IMU gaps and drained the MAX30102 FIFO before stopping a stream.
