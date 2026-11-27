# PulseFrame BLE protocol v1

## GATT service

| Item | UUID | Properties |
|---|---|---|
| PulseFrame PPG service | `9f7a0001-8f2b-4d9a-a3c1-6f5e2a1b0001` | Primary service |
| Raw PPG | `9f7a0002-8f2b-4d9a-a3c1-6f5e2a1b0001` | Read, Notify |
| Control | `9f7a0003-8f2b-4d9a-a3c1-6f5e2a1b0001` | Read, Write |

Device local name: `PulseFrame`.

## Control characteristic

Write exactly one byte:

- `0x01`: start PPG streaming; reset the per-session sample index to zero.
- `0x02`: stop PPG streaming; the firmware flushes a final partial packet if present.

The website subscribes to Raw PPG notifications before it sends `0x01`.

## Raw PPG notification

All multi-byte fields use little-endian encoding.

| Byte offset | Size | Meaning |
|---:|---:|---|
| 0 | 1 | Magic byte `0x50` (`P`) |
| 1 | 1 | Protocol version `0x01` |
| 2 | 1 | Number of samples: 1 or 2 |
| 3 | 1 | Reserved; currently zero |
| 4 | 4 | Sample index of the first sample (`uint32`) |
| 8 | 3 | RED sample 0, unsigned 18-bit value |
| 11 | 3 | IR sample 0, unsigned 18-bit value |
| 14 | 3 | RED sample 1, if count = 2 |
| 17 | 3 | IR sample 1, if count = 2 |

Notification length is `8 + 6 * sample_count` bytes: 14 bytes for one sample or 20 bytes for two samples. A two-sample packet fits the default ATT MTU 23 payload of 20 bytes.

Each RED/IR sample is packed as a 24-bit little-endian integer. Only the low 18 bits are meaningful:

```text
value = byte0 | (byte1 << 8) | ((byte2 & 0x03) << 16)
```

The nominal sample rate is 100 Hz. The browser reconstructs relative sample time as `sample_index / 100` seconds. The index allows the browser to detect gaps and duplicates.

## Processing notes

The website runs a preliminary 0.5–4 Hz IIR filter on each channel and estimates a candidate pulse rate from an 8-second IR autocorrelation window. These values are experimental and not clinically validated. The raw RED and IR values are stored unchanged for future reprocessing.
