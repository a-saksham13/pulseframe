# PulseFrame M3.0.1 — IMU notification integration fix

## Root cause

M3.0.0 firmware sends one 20-byte IMU protocol-v1 notification per sample. `decodeImuPacket()` in `docs/js/ble.js` decoded each notification into a single object, but `processImuPacket()` in `docs/js/app.js` attempted to iterate `packet.samples`. This threw before the sample was passed to the motion processor, counted or persisted. PPG was unaffected because its decoder returns a batch envelope with a `samples` array.

## Fix

- Added `normalizeImuPayload()` to turn a single decoded sample into a one-element array and preserve support for future `{ samples: [...] }` payloads.
- Updated `processImuPacket()` to process normalized samples.
- Improved IMU notification-handler error messaging and diagnostics.
- Changed the initial IMU card footnote to say that hardware is detected and the browser is waiting for the first notification.
- Changed the motion graph empty state to “Waiting for IMU samples…”.
- Bumped the service-worker cache to `pulseframe-static-v9-m3-0-1`.

## Compatibility

No firmware changes, BLE UUID changes, packet-layout changes or IndexedDB schema changes. **Do not reflash the XIAO** for this release.

## Verification

All five Node test suites, JavaScript syntax checks, HTML/local-asset checks and service-worker asset checks pass. Physical BLE verification on a supported Android phone remains to be performed after deployment.
