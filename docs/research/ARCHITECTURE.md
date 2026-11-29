# System architecture

## Scope

PulseFrame is a local-first prototype that combines optical PPG and frame-motion acquisition. The current application target is a single eyewear-mounted MAX30102 sensor location and an MPU6050 mounted to move with the frame. Sensor placement and activity labels are not entered by the wearer in the end-user UI.

## Data path

1. The MAX30102 and MPU6050 share the XIAO ESP32-C3 I²C bus.
2. Firmware acquires RED/IR PPG at a nominal 100 Hz and IMU samples at a nominal 25 Hz.
3. Firmware encodes the samples into version-1 BLE notifications. The PPG stream-sync characteristic provides the first PPG FIFO sample's elapsed timestamp in the same ESP32 stream-start timebase used by IMU notifications.
4. The browser receives BLE notifications, validates packet structure and sample continuity, and performs signal processing.
5. PPG rows, IMU rows, session metadata and derived metrics are written to IndexedDB in bounded chunks. The application presents a live pulse trend, session history and aggregate insights.
6. The user can export a versioned local backup and restore it on the same or another browser/device. Sample-write failures are tracked at session level so a partial raw-data archive is not labelled as fully saved.

## Components

| Component | Responsibility |
|---|---|
| `firmware/PulseFrame_ESP32C3/` | Sensor initialization, PPG FIFO draining, IMU schedule, BLE GATT server, packet encoding and stream timestamping |
| `docs/js/ble.js` | Web Bluetooth connection, GATT discovery, notifications and binary packet decoding |
| `docs/js/processor.js` | PPG filtering, pulse candidate generation, quality and respiratory modulation estimates |
| `docs/js/contact-monitor.js` | Optical-contact and channel-quality state tracking |
| `docs/js/motion.js` | IMU features, session baseline and heuristic motion classification |
| `docs/js/session-validation.js` | Sample-index continuity and session summary statistics |
| `docs/js/database.js` | IndexedDB session/chunk persistence, deletion, storage estimates and restore transaction |
| `docs/js/data-management.js` | Backup schema validation, raw-retention options and aggregate movement summaries |
| `docs/js/app.js` | Browser UI, acquisition orchestration, session lifecycle, analytics and exports |

## Timing model

PPG sample time is reconstructed from the stream-sync timestamp plus the sample index at the nominal 10 ms period. IMU notifications carry their own elapsed millisecond timestamp from the same ESP32 stream-start clock. The browser defers PPG/IMU association until a future IMU timestamp is received, then selects the nearest timestamp within ±65 ms. A 22 ms future-bracket wait and a bounded queue timeout reduce past-only association bias.

The method is a coarse software association. PPG sample timestamps after the first FIFO sample are reconstructed from the nominal sampling interval; the devices do not share a hardware sample trigger. The measured timing residuals therefore do not establish precision synchronisation or pulse-transit-time suitability.

## Deployment

`docs/` is the GitHub Pages site root. `.github/workflows/pages.yml` publishes this directory. `.github/workflows/tests.yml` runs the Node test suite separately. The application does not require a server-side API or cloud database.
