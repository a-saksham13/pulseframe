# PulseFrame BLE protocol — stream v1 and offline archive v1

The live PPG, IMU and PPG stream-sync formats retain their version-1 layouts. Firmware v4.2.2 adds an offline archive control/data/status characteristic group and uses the readable archive-status characteristic to confirm that Stop has ended both capture states. Archive records are transferred in small notifications, checksummed by CRC32, and retained by the device until the phone acknowledges a successful IndexedDB commit.

## GATT service

| Item | UUID | Properties |
|---|---|---|
| PulseFrame service | `9f7a0001-8f2b-4d9a-a3c1-6f5e2a1b0001` | Primary service |
| Raw PPG | `9f7a0002-8f2b-4d9a-a3c1-6f5e2a1b0001` | Read, Notify |
| Control | `9f7a0003-8f2b-4d9a-a3c1-6f5e2a1b0001` | Read, Write |
| IMU | `9f7a0004-8f2b-4d9a-a3c1-6f5e2a1b0001` | Read, Notify |
| IMU status | `9f7a0005-8f2b-4d9a-a3c1-6f5e2a1b0001` | Read |
| PPG stream sync | `9f7a0006-8f2b-4d9a-a3c1-6f5e2a1b0001` | Read, Notify |
| Offline archive control | `9f7a0007-8f2b-4d9a-a3c1-6f5e2a1b0001` | Write |
| Offline archive data | `9f7a0008-8f2b-4d9a-a3c1-6f5e2a1b0001` | Notify |
| Offline archive status | `9f7a0009-8f2b-4d9a-a3c1-6f5e2a1b0001` | Read |

Device local name: `PulseFrame`.

The IMU status characteristic contains ASCII `IMU_READY` or `NO_IMU`. The PPG stream-sync characteristic initially contains ASCII `PPG_SYNC_V1`; once the first actual PPG FIFO sample is read, firmware replaces it with the 8-byte sync packet and sends a notification.

## Live control characteristic

Write exactly one byte:

- `0x01`: start PPG and IMU streaming; reset the PPG sample index and shared stream time origin.
- `0x02`: stop both streams and flush a final partial packet/block where possible.

For firmware v4.2.2, a successful GATT write response is not treated as proof that capture has stopped. The browser reads the 32-byte archive-status characteristic before sending Stop and polls it afterward. It only finalizes the phone-side session when both `recording active` (flag bit 0) and `offline archive capture active` (flag bit 1) are clear for the same device session ID. If the status characteristic cannot be read or either flag remains active after the timeout, the app keeps the session open and asks the wearer to remain connected and retry Stop. Older firmware without the archive-status characteristic cannot provide this confirmation and is not considered Stop-confirmable by this app version.

When BLE disconnects, firmware logs one of two states: active capture continues into the offline archive, or the device is idle with no active recording. The disconnect message is based on the actual `recordingActive` flag, not emitted unconditionally.

The browser subscribes to PPG, PPG-sync and IMU notifications before issuing `0x01`.

## PPG notification — protocol v1

All multi-byte fields are little-endian.

| Byte offset | Size | Meaning |
|---:|---:|---|
| 0 | 1 | Magic byte `0x50` (`P`) |
| 1 | 1 | Protocol version `0x01` |
| 2 | 1 | Number of samples: 1 or 2 |
| 3 | 1 | Reserved; zero |
| 4 | 4 | First PPG sample index (`uint32`) |
| 8 | 3 | RED sample 0, unsigned 18-bit |
| 11 | 3 | IR sample 0, unsigned 18-bit |
| 14 | 3 | RED sample 1, if count = 2 |
| 17 | 3 | IR sample 1, if count = 2 |

Length is `8 + 6 * sample_count` bytes. Two PPG samples use 20 bytes. Nominal PPG sampling is 100 Hz.

## IMU notification — protocol v1

Each notification is 20 bytes and contains one MPU6050 sample.

| Byte offset | Size | Meaning |
|---:|---:|---|
| 0 | 1 | Magic byte `0x49` (`I`) |
| 1 | 1 | IMU protocol version `0x01` |
| 2 | 1 | Flags; bit 0 set means valid sample |
| 3 | 1 | Reserved; zero |
| 4 | 4 | Elapsed milliseconds from shared stream start (`uint32`) |
| 8 | 2 | Acceleration X, signed int16, milli-g |
| 10 | 2 | Acceleration Y, signed int16, milli-g |
| 12 | 2 | Acceleration Z, signed int16, milli-g |
| 14 | 2 | Gyroscope X, signed int16, 0.1 degree/second |
| 16 | 2 | Gyroscope Y, signed int16, 0.1 degree/second |
| 18 | 2 | Gyroscope Z, signed int16, 0.1 degree/second |

Nominal IMU acquisition/notification rate: 25 Hz (40 ms period). The MPU6050 uses a 10 Hz digital low-pass filter.

## PPG stream-sync notification — protocol v1

Exactly 8 bytes; all multi-byte fields are little-endian.

| Byte offset | Size | Meaning |
|---:|---:|---|
| 0 | 1 | Magic byte `0x54` (`T`) |
| 1 | 1 | Sync protocol version `0x01` |
| 2 | 1 | Reserved; zero |
| 3 | 1 | Reserved; zero |
| 4 | 4 | Elapsed milliseconds from stream start to first actual PPG sample (`uint32`) |

The browser reconstructs nominal PPG sample time at 10 ms intervals and associates IMU features using the same ESP32 elapsed-time clock. It waits for a future IMU timestamp and selects the nearest timestamp within ±65 ms. This is coarse software timestamp association, not precision synchronisation or PTT-grade timing.

## Offline archive protocol v1

All archive notifications are at most 20 bytes. Multi-byte fields are little-endian. The archive data characteristic emits frames beginning with magic byte `0xA7`.

### Control writes

- `0x01`: request the next oldest committed record. The device sends one record, then waits for acknowledgement before sending another.
- `0x02` followed by a 4-byte `uint32` record ID: acknowledge the record after the browser has validated it and committed its chunk and session metadata in one IndexedDB transaction.

After processing an ACK, the device sends an ACK confirmation frame (kind `0x06`) containing the record ID and a success byte. The browser does not request the next record until this confirmation matches the pending record ID. The device pins the record being transmitted so concurrent compaction cannot replace its slot; the pin is released after ACK processing or disconnect. A separate capture payload buffer prevents new sensor blocks from modifying the in-flight BLE payload. The browser's unique key is `deviceSessionId:recordId` and prevents duplicate local chunks after a lost ACK confirmation.

The firmware checks the boolean result of each NimBLE notification call. A frame index advances only when the stack accepts that frame; rejected notifications are retried in place. ACK, EMPTY and archive-error response frames are held in a one-frame response queue and retried while the BLE connection remains active. The queue is cleared on disconnect, after which the browser requests the oldest unacknowledged record again.

### BEGIN frames

A record begins with exactly three 20-byte frames:

| Frame byte | Meaning |
|---:|---|
| 0 | Magic `0xA7` |
| 1 | Kind `0x01` (BEGIN) |
| 2 | Header part index: 0, 1 or 2 |
| 3 | Header part count: 3 |
| 4–19 | 16 bytes of header data |

Part 0 data: record ID (`uint32`), device session ID (`uint32`), session start epoch milliseconds (`uint64`).

Part 1 data: tier (`uint8`: 1 raw, 2 medium, 3 minute, 4 hourly, 5 daily); PPG count (`uint16`); IMU count (`uint16`); elapsed start (`uint32`); first original PPG sample index (`uint32`); original PPG sample count represented by the block (`uint16`). In raw/medium tiers, PPG and IMU counts are the waveform rows actually stored. In summary tiers, the two count fields are downsampled PPG count and original 25 Hz IMU coverage count respectively; the summary payload contains the full 32-bit counts and the 16-bit header fields are saturated when necessary. For summary tiers, the exact original PPG count is also stored in the payload.

Part 2 data: PPG stream offset (`uint32`); payload length (`uint16`); payload CRC32 (`uint32`); record flags / original IMU count (`uint8`); nominal waveform sample rate (`uint8`: 100 raw, 25 medium, 0 summary). For raw and medium waveform tiers, the low byte carries the exact number of original 25 Hz IMU samples represented by the 10-second record (0–250). Medium records retain roughly every fifth IMU sample in their waveform payload, so this field preserves exact source coverage independently of the retained waveform count. Summary-tier records set this byte to zero.

### DATA frames

Each DATA frame is 20 bytes:

| Byte offset | Size | Meaning |
|---:|---:|---|
| 0 | 1 | Magic `0xA7` |
| 1 | 1 | Kind `0x02` (DATA) |
| 2 | 2 | Payload fragment index (`uint16`) |
| 4 | 16 | Payload bytes (final fragment may be partially filled) |

Fragments are concatenated in ascending index order until the advertised payload length is reached.

### END, EMPTY, ERROR and ACK frames

- **END:** 8 bytes: `0xA7`, kind `0x03`, payload length (`uint16`), payload CRC32 (`uint32`). The browser checks both header/END agreement and CRC32 before parsing.
- **EMPTY:** 2 bytes: `0xA7`, kind `0x04`. No committed record remains. If a recording is still active, firmware flushes the final partial RAM block before returning EMPTY, then resumes live streaming.
- **ERROR:** 3 bytes: `0xA7`, kind `0x05`, error code (`uint8`). Code `1` reports that the latest offline block could not be committed to flash; it is not an EMPTY response.
- **ACK:** 7 bytes: `0xA7`, kind `0x06`, acknowledged record ID (`uint32`), success (`uint8`, `1` for committed removal, `0` for failure).

### Archive payload tiers

- **Raw:** `ppgCount` pairs of 18-bit RED/IR values (6 bytes per pair), followed by `imuCount` 16-byte IMU rows (elapsed time plus six signed axes).
- **Medium:** each PPG sample represents an average of up to four original samples, stored as two scaled `uint16` values (4 bytes); IMU samples are retained at roughly every fifth original sample (16 bytes each). `original PPG sample count` in the header preserves exact represented coverage for partial blocks.
- **Minute/hourly/daily summaries:** 56-byte records with elapsed end, downsampled and original PPG counts, exact original 25 Hz IMU coverage count, RED/IR mean/std/min/max, acceleration dynamic RMS, gyroscope RMS, aggregation flags and exact original PPG count. The IMU RMS values are calculated from the roughly 5 Hz samples retained in the medium tier, then combined across summary intervals using represented sample counts as duration weights. These are signal/motion summaries, not waveform data or physiological estimates.

## Archive status characteristic

The readable status characteristic is 32 bytes. Firmware refreshes it after START and after Stop has drained the FIFO, attempted to commit the final offline block, and cleared both capture flags:

| Byte offset | Size | Meaning |
|---:|---:|---|
| 0 | 1 | Magic `0x53` (`S`) |
| 1 | 1 | Version `0x01` |
| 2 | 1 | Flags: bit 0 recording active, bit 1 offline archive capture active, bit 2 previous session interrupted, bit 3 IMU available, bit 4 archive write failure |
| 3 | 1 | Reserved |
| 4 | 4 | Device session ID |
| 8 | 8 | Session start epoch milliseconds |
| 16 | 4 | PPG stream offset milliseconds |
| 20 | 4 | Current PPG sample index |
| 24 | 4 | IMU sample count |
| 28 | 4 | Archive overflow/corruption/overwrite counter |

## I²C bus

Both sensors share the XIAO ESP32-C3 I²C bus: SDA D4/GPIO6, SCL D5/GPIO7, MAX30102 `0x57`, MPU6050 `0x68` (AD0 LOW), 3V3 and common GND.

## Compatibility and timing limits

Older firmware that does not expose UUIDs `0007`–`0009` remains usable for live PPG/IMU streams but cannot recover samples captured while the phone is absent. M3.0.1 may lack the PPG-sync characteristic and cannot guarantee PPG/IMU alignment. M3.0.2 and later include the PPG-sync read-back path. The v4.2.2 archive protocol is additive and does not change the original PPG, IMU or sync packet layouts.

The elapsed-time field is `uint32` milliseconds and wraps after approximately 49.7 days of uninterrupted capture. It is intended for sessions much shorter than that. Archived medium waveforms can support exploratory pulse analysis only; summary tiers do not support beat-level metrics, calibrated SpO₂, respiration or PTT analysis.
