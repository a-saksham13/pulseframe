# PulseFrame BLE protocol — M3.0.3

M3.0.3 retains the PPG v1, IMU v1, START/STOP control payloads and PPG stream-sync characteristic introduced in M3.0.2. It does not change BLE UUIDs or packet layouts. The browser now defers PPG-to-IMU association until a future IMU timestamp has arrived, then chooses the nearest timestamp within a 65 ms tolerance.

## GATT service

| Item | UUID | Properties |
|---|---|---|
| PulseFrame service | `9f7a0001-8f2b-4d9a-a3c1-6f5e2a1b0001` | Primary service |
| Raw PPG | `9f7a0002-8f2b-4d9a-a3c1-6f5e2a1b0001` | Read, Notify |
| Control | `9f7a0003-8f2b-4d9a-a3c1-6f5e2a1b0001` | Read, Write |
| IMU | `9f7a0004-8f2b-4d9a-a3c1-6f5e2a1b0001` | Read, Notify |
| IMU status | `9f7a0005-8f2b-4d9a-a3c1-6f5e2a1b0001` | Read |
| PPG stream sync | `9f7a0006-8f2b-4d9a-a3c1-6f5e2a1b0001` | Read, Notify |

Device local name: `PulseFrame`.

The IMU status characteristic contains ASCII `IMU_READY` or `NO_IMU`.

The PPG stream-sync characteristic initially contains ASCII `PPG_SYNC_V1`. At stream start, firmware resets it to this marker. When the first actual PPG FIFO sample is read, firmware replaces its value with the 8-byte sync packet below and sends a notification. The browser subscribes before START and also polls the readable characteristic briefly after START, so a missed notification can be recovered by read-back.

## Control characteristic

Write exactly one byte:

- `0x01`: start PPG and IMU streaming; reset the PPG sample index and shared stream time origin.
- `0x02`: stop both streams; firmware flushes a final partial PPG packet.

The browser subscribes to PPG, PPG-sync and IMU notifications before issuing `0x01`.

## PPG notification — protocol v1 (unchanged)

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

Length is `8 + 6 * sample_count` bytes. Two PPG samples use 20 bytes, fitting the default ATT MTU 23 notification payload. Nominal PPG sampling is 100 Hz.

## IMU notification — protocol v1 (unchanged)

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

Nominal IMU acquisition/notification rate: 25 Hz (40 ms period). The MPU6050 is configured with a 10 Hz digital low-pass filter.

## PPG stream-sync notification — protocol v1 (introduced in M3.0.2)

Exactly 8 bytes; all multi-byte fields are little-endian.

| Byte offset | Size | Meaning |
|---:|---:|---|
| 0 | 1 | Magic byte `0x54` (`T`) |
| 1 | 1 | Sync protocol version `0x01` |
| 2 | 1 | Reserved; zero |
| 3 | 1 | Reserved; zero |
| 4 | 4 | Elapsed milliseconds from shared stream start to the first actual PPG sample (`uint32`) |

The first PPG sample has sample index 0. The browser computes the nominal PPG time for sample `i` as:

`ppg_elapsed_ms(i) = first_ppg_sample_elapsed_ms + i * 10`

The IMU time comes directly from its `elapsed_ms` field. Both therefore refer to the same ESP32 stream-start clock for coarse Phase-3 alignment. The browser waits until the latest received IMU timestamp is at least 22 ms beyond the PPG timestamp (or the association timeout/stream end), then searches timestamped history in both directions and only attaches motion context when the nearest IMU feature is within ±65 ms. It records signed residual, absolute age and association status.

This is a coarse software timestamp association. The first PPG timestamp is taken when the FIFO sample is read, and sample times after that are reconstructed at the nominal 100 Hz. It is **not** a precision common sampling clock and must not be used to claim PTT accuracy.

If both sync notification and read-back fail, the browser preserves raw data with an explicit `sync_missing_fallback_zero` status. Such a session is marked unaligned; no exact PPG/IMU association is claimed.

## I²C bus

Both sensors share the XIAO ESP32-C3 I²C bus:

- SDA: D4 / GPIO6
- SCL: D5 / GPIO7
- MAX30102: `0x57`
- MPU6050: `0x68` (AD0 LOW/default)
- Power: 3V3 and common GND

## Compatibility

The PPG v1 and IMU v1 packet formats are unchanged. M3.0.1 firmware without the PPG-sync characteristic remains PPG/IMU compatible, but the browser must record `legacy_zero_offset_assumed` and cannot guarantee PPG/IMU time alignment. M3.0.2 and later firmware add the PPG-sync characteristic and read-back path. M3.0.3 changes only browser-side association timing and firmware stream-stop FIFO draining; it does not change the BLE packet contract.
