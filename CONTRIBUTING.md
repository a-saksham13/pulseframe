# Contributing

Contributions that improve reproducibility, signal-quality handling, accessibility, BLE reliability, documentation or test coverage are welcome.

## Development setup

- Node.js 18 or newer for automated tests.
- Arduino IDE with the XIAO ESP32-C3 board package and firmware libraries for hardware work.
- Chrome on Android for the intended Web Bluetooth hardware workflow.

## Checks before submitting a change

```bash
npm test
node --check docs/js/app.js
node --check docs/js/ble.js
node --check docs/js/processor.js
node --check docs/js/motion.js
```

Changes to BLE packet layouts must update the firmware, browser decoder, protocol specification and static contract tests together. Changes to derived metrics should include synthetic tests and clearly state assumptions and validation limits. Do not add claims of medical accuracy without an appropriate reference study.

## Data and privacy

Do not commit individual-level raw PPG/IMU recordings, session metadata, browser backups, device identifiers, or other personal sensor data. Use synthetic fixtures or de-identified aggregate outputs where possible. Keep locally collected data outside the public repository unless the data subject has explicitly approved its publication and the repository documents the dataset's consent and handling conditions.

## Pull requests

Describe the change, its rationale, tests performed, hardware/platform used (if any), and any known limitations. Do not state that firmware or physical-device validation passed unless it was actually performed.
