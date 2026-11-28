# PulseFrame BLE protocol — M3.0.0

The existing PPG characteristic and control command are unchanged. M3 adds an IMU notification characteristic and a separate read-only IMU hardware-status characteristic to the existing GATT service.

## GATT service

| Item | UUID | Properties |
|---|---|---|
| PulseFrame service | `9f7a0001-8f2b-4d9a-a3c1-6f5e2a1b0001` | Primary service |
| Raw PPG | `9f7a0002-8f2b-4d9a-a3c1-6f5e2a1b0001` | Read, Notify |
| Control | `9f7a0003-8f2b-4d9a-a3c1-6f5e2a1b0001` | Read, Write |
| IMU | `9f7a0004-8f2b-4d9a-a3c1-6f5e2a1b0001` | Read, Notify |
| IMU status | `9f7a0005-8f2b-4d9a-a3c1-6f5e2a1b0001` | Read |

Device local name: `PulseFrame`.

The read-only IMU status characteristic contains the ASCII string `IMU_READY` or `NO_IMU`. It lets the browser distinguish an installed GATT characteristic from an MPU6050 that was actually detected during firmware startup. This status is kept separate from binary IMU notifications.

## Control characteristic

Write exactly one byte:

- `0x01`: start PPG and IMU streaming; reset the PPG sample index and shared stream time origin.
- `0x02`: stop both streams; firmware flushes a final partial PPG packet.

The browser subscribes to PPG and IMU notifications before issuing `0x01`.

## PPG notification — protocol v1 (unchanged)

All multi-byte fields use little-endian encoding.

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

Notification length is `8 + 6 * sample_count` bytes. Two PPG samples use 20 bytes and fit the default ATT MTU 23 notification payload.

Nominal PPG sampling: 100 Hz. Relative PPG time: `sample_index / 100` seconds.

## IMU notification — protocol v1 (new in M3)

Each notification is exactly 20 bytes and contains one MPU6050 sample.

| Byte offset | Size | Meaning |
|---:|---:|---|
| 0 | 1 | Magic byte `0x49` (`I`) |
| 1 | 1 | IMU protocol version `0x01` |
| 2 | 1 | Flags; bit 0 set means a valid IMU sample |
| 3 | 1 | Reserved; zero |
| 4 | 4 | Elapsed milliseconds from the shared stream-start time (`uint32`) |
| 8 | 2 | Acceleration X, signed int16, milli-g (mg) |
| 10 | 2 | Acceleration Y, signed int16, milli-g (mg) |
| 12 | 2 | Acceleration Z, signed int16, milli-g (mg) |
| 14 | 2 | Gyroscope X, signed int16, 0.1 degree/second |
| 16 | 2 | Gyroscope Y, signed int16, 0.1 degree/second |
| 18 | 2 | Gyroscope Z, signed int16, 0.1 degree/second |

Nominal IMU read/notification schedule: 25 Hz (40 ms period). The MPU6050 is polled by the ESP32 at this schedule with its 10 Hz digital low-pass filter enabled. Relative IMU time: `elapsed_ms / 1000` seconds.

The shared time origin supports coarse Phase 3 correlation between motion and PPG. PPG time is derived from the MAX30102 sample index at nominal 100 Hz; IMU time is the ESP32 elapsed time at the 25 Hz read schedule. This is not a precision hardware synchronization scheme and must not be used to claim PTT accuracy.

## I2C bus

Both sensors share the XIAO ESP32-C3 I2C bus:

- SDA: D4 / GPIO6
- SCL: D5 / GPIO7
- MAX30102: I2C address `0x57`
- MPU6050: I2C address `0x68` (AD0 low/default)
- Power: 3V3 and common GND

The addresses are different, so the sensors can coexist on the same bus. No I2C multiplexer is required for this pair.

## Compatibility

The browser treats the IMU characteristic as optional. An older M2.5.x firmware with only the PPG and Control characteristics can still connect and stream PPG, but it will show IMU unavailable. M3 firmware exposes the IMU characteristic.
