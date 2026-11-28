# PulseFrame M3.0.0 — Hardware wiring

## Parts

- Seeed Studio XIAO ESP32-C3
- MAX30102 breakout
- GY-521 breakout containing MPU6050
- Breadboard/jumper wires for bench testing

## Shared I2C bus

Power the XIAO off before changing wiring. Both sensors connect to the same XIAO I2C bus because their normal addresses differ.

| XIAO ESP32-C3 | MAX30102 | GY-521 / MPU6050 |
|---|---|---|
| 3V3 | VIN/VCC | VCC |
| GND | GND | GND |
| D4 / SDA / GPIO6 | SDA | SDA |
| D5 / SCL / GPIO7 | SCL | SCL |

Leave the following GY-521 pins unconnected for this prototype:

- `AD0`: leave at its default low state; firmware expects address `0x68`.
- `INT`, `XDA`, `XCL`: not used.

Expected I2C addresses:

- MAX30102: `0x57`
- MPU6050: `0x68`

Do not connect either breakout's VCC to 5V. Use the XIAO 3V3 output and a common ground. Keep the I2C wiring short for bench testing. If the boards have pull-up resistors on SDA/SCL, the combined bus should still be stable; if I2C becomes unreliable, inspect the breakout pull-ups and wiring before changing firmware.

## Physical mounting

For Phase 3, attach the GY-521 firmly to the glasses frame. It should move with the frame, not swing on loose wires. The sensor axes do not need to be aligned to the face for the initial dynamic-motion experiment, but keep the orientation fixed between trials and note the mounting orientation.

Do not wear the prototype while the board, solder joints or wires are loose. Do not use the LiPo charger/battery assembly during the first integrated bench test; power the XIAO by USB.

## Firmware sensor settings

- MAX30102: 100 Hz, RED + IR, unchanged PPG protocol v1.
- MPU6050 accelerometer: ±4 g.
- MPU6050 gyroscope: ±500 °/s.
- MPU6050 digital low-pass filter: 10 Hz.
- IMU read/notification schedule: nominal 25 Hz (40 ms).

The Adafruit MPU6050 library reports acceleration in m/s² and angular rate in rad/s. Firmware converts these to milli-g and 0.1 °/s fixed-point integers for compact BLE packets.
