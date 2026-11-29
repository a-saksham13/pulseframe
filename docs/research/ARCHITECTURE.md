# System architecture

## Scope

PulseFrame is a local-first smart-eyewear research prototype using a fixed eyewear-mounted MAX30102 PPG sensor and an MPU6050 mounted to move with the frame. Sensor placement and activity labels are not entered by the wearer in the end-user UI.

## Data paths

### Normal BLE-connected capture

1. The MAX30102 and MPU6050 share the XIAO ESP32-C3 I²C bus.
2. Firmware acquires RED/IR PPG at a nominal 100 Hz and IMU samples at a nominal 25 Hz.
3. Firmware streams version-1 PPG and IMU notifications with a shared elapsed-time origin.
4. The browser validates packet structure and sample continuity, performs signal processing, and commits local chunks and metrics to IndexedDB.

### BLE-disconnected capture and recovery

1. While an active recording is disconnected, firmware captures 10-second raw blocks in RAM and commits them to a bounded LittleFS ring.
2. When the raw ring fills, the oldest blocks are averaged/downsampled into a medium tier. Older tiers are progressively aggregated into minute, hour and day signal/motion summaries.
3. On reconnect, the browser requests the oldest archive record and receives a CRC-protected, fragmented BLE transfer.
4. The browser commits the block and session snapshot in one IndexedDB transaction. It acknowledges the device record only after that transaction completes.
5. The device frees an acknowledged record and continues with the next. Lost acknowledgements cause safe retries; the browser deduplicates repeated blocks.
6. After committed backlog and the final partial RAM block have been drained, live streaming resumes.

## Components

| Component | Responsibility |
|---|---|
| `firmware/PulseFrame_ESP32C3/PulseFrame_ESP32C3.ino` | Sensor acquisition, stream timestamps, BLE GATT server, archive control and record transfer |
| `firmware/PulseFrame_ESP32C3/OfflineArchive.h` | LittleFS ring files, CRC-protected records, tier compaction and bounded overflow policy |
| `firmware/PulseFrame_ESP32C3/partitions.csv` | 4 MB flash partition layout for app, NVS, OTA metadata and archive filesystem |
| `docs/js/ble.js` | Web Bluetooth discovery, live notifications, archive record transfer and ACK sequence |
| `docs/js/offline-archive.js` | Archive frame assembly, payload decoding and CRC verification |
| `docs/js/archive-import.js` | Device-record conversion, interval de-duplication and summary coverage accounting |
| `docs/js/processor.js` | PPG filtering, pulse candidate generation, quality and respiratory-modulation estimates |
| `docs/js/contact-monitor.js` | Optical contact and channel-quality state tracking |
| `docs/js/motion.js` | IMU features, session baseline and heuristic motion classification |
| `docs/js/session-validation.js` | Sample-index continuity and session summary statistics |
| `docs/js/database.js` | IndexedDB session/chunk persistence, atomic archive commits and restore transactions |
| `docs/js/data-management.js` | Backup schema validation, browser retention, metric roll-ups and daily signal aggregates |
| `docs/js/app.js` | Browser UI, live/recovered acquisition orchestration, session lifecycle, analytics and exports |

## Data integrity boundaries

- ESP32 archive records carry a record ID, session ID, timestamps/sample indices, tier metadata, payload length and CRC32.
- Compaction commits a replacement record before invalidating its source records.
- Phone import validates the CRC before parsing and stores the chunk and parent session atomically.
- The device ACK is sent only after IndexedDB transaction completion.
- The browser's unique `deviceBlockKey` makes repeated transfer idempotent. Summary imports account for partial overlap with already imported waveform or coarser summary coverage.
- The device archive is temporary and bounded; the browser database is the normal longer-term store. Both have explicit storage-full/failure handling.

## Timing model

PPG sample time is reconstructed from the stream-sync timestamp plus the sample index at the nominal 10 ms period. IMU notifications carry their own elapsed-millisecond timestamp from the same ESP32 stream-start clock. The browser defers PPG/IMU association until a future IMU timestamp is received, then selects the nearest timestamp within ±65 ms. A 22 ms future-bracket wait and a bounded queue timeout reduce past-only association bias.

The method is a coarse software association. PPG sample timestamps after the first FIFO sample are reconstructed from the nominal sampling interval; the devices do not share a hardware sample trigger. The measured timing residuals therefore do not establish precision synchronisation or pulse-transit-time suitability.

## Deployment

`docs/` is the GitHub Pages site root. `.github/workflows/pages.yml` publishes this directory. `.github/workflows/tests.yml` runs the Node test suite. The application does not require a server-side API or cloud database. The firmware's sketch-local `partitions.csv` must be present during the Arduino-ESP32 build so the archive partition and application size match the compiled firmware.
