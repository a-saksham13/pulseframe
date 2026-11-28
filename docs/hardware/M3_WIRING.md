# PulseFrame M3.0.3 — Hardware wiring

## Parts

- Seeed Studio XIAO ESP32-C3
- MAX30102 breakout
- GY-521 breakout containing MPU6050
- Breadboard/jumper wires for bench testing

## Shared I²C bus

Power the XIAO off before changing wiring. Both sensors connect to the same XIAO I²C bus because their normal addresses differ.

| XIAO ESP32-C3 | MAX30102 | GY-521 / MPU6050 |
|---|---|---|
| 3V3 | VIN/VCC | VCC |
| GND | GND | GND |
| D4 / SDA / GPIO6 | SDA | SDA |
| D5 / SCL / GPIO7 | SCL | SCL |

Leave GY-521 pins `INT`, `XDA` and `XCL` unconnected. Leave AD0 at its default LOW state; firmware expects address `0x68`. The MAX30102 is expected at `0x57`.

Use 3.3 V, not 5 V. Keep I²C wiring short for bench testing. Secure the GY-521 firmly to the glasses frame; it should move with the frame and not wobble independently. Do not wear the prototype with loose wires or exposed connections. Use USB power for initial tests; leave the LiPo/charger disconnected.

## Firmware settings

- MAX30102: 100 Hz, RED + IR.
- MPU6050 accelerometer: ±4 g.
- MPU6050 gyroscope: ±500 °/s.
- MPU6050 digital low-pass filter: 10 Hz.
- IMU read/notification schedule: nominal 25 Hz (40 ms).
- PPG protocol v1 and IMU protocol v1 are unchanged from M3.0.0.
- M3.0.2 introduced the PPG stream-sync characteristic; M3.0.3 uses deferred nearest-sample association to reduce asynchronous notification bias.

The Adafruit MPU6050 library reports acceleration in m/s² and angular rate in rad/s. Firmware converts these to milli-g and 0.1 °/s for BLE packets.

## Coarse PPG/IMU alignment

The firmware timestamps the first actual PPG FIFO sample relative to the stream-start clock and exposes the timestamp through a dedicated BLE read/notify characteristic. The browser adds nominal 10 ms per PPG sample index and compares it with IMU elapsed milliseconds. This is intended for Phase-3 motion/PPG correlation, not precision pulse-transit-time measurement.
