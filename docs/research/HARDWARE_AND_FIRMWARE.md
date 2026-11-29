# Hardware and firmware

## Bill of materials

- Seeed Studio XIAO ESP32-C3 development board.
- MAX30102 reflective red/infrared PPG breakout.
- GY-521 breakout containing the MPU6050 six-axis IMU.
- Breadboard and jumper wires for bench testing.
- Eyewear frame or a rigid frame fixture for mounting the optical sensor and IMU.

## Wiring

| XIAO ESP32-C3 | MAX30102 | GY-521 / MPU6050 |
|---|---|---|
| 3V3 | VIN/VCC | VCC |
| GND | GND | GND |
| D4 / GPIO6 / SDA | SDA | SDA |
| D5 / GPIO7 / SCL | SCL | SCL |

Use a shared 3.3 V supply and common ground. The expected device addresses are MAX30102 `0x57` and MPU6050 `0x68` (AD0 LOW). The IMU should be rigidly fixed to the frame so it follows frame motion.

## Firmware configuration

| Parameter | Value |
|---|---|
| PPG sensor | MAX30102 |
| PPG channels | RED and IR |
| PPG sample rate | 100 Hz nominal |
| IMU | MPU6050 |
| Accelerometer range | ±4 g |
| Gyroscope range | ±500 °/s |
| MPU6050 DLPF | 10 Hz |
| IMU sample rate | 25 Hz nominal |
| BLE device name | `PulseFrame` |
| Firmware version included | M3.0.3 |

The app-level M3.0.4 motion-baseline logic is browser-side. The firmware does not need a new flash for the M3.0.4 processing refinement or the v4.0.0 web interface changes.

## Arduino dependencies

Install the following Arduino libraries:

- SparkFun MAX3010x Pulse and Proximity Sensor Library.
- NimBLE-Arduino 2.x.
- Adafruit MPU6050.
- Adafruit Unified Sensor.
- Adafruit BusIO.

Open `firmware/PulseFrame_ESP32C3/PulseFrame_ESP32C3.ino`, select the XIAO ESP32-C3 board and the correct serial port, then build and upload through Arduino IDE. Serial output is configured for 115200 baud.

## Firmware behaviour on BLE disconnect

The BLE disconnect callback clears `clientConnected` and `streaming`. In the main loop, the MAX30102 FIFO continues to be drained to prevent hardware FIFO overflow, but `keepSamples` is false while disconnected, so those samples are discarded. IMU sampling/notifications also require an active BLE connection and stream. The current firmware therefore does not provide offline recording or later replay.

## Hardware validation status

The browser and firmware contracts are covered by static tests, and the JavaScript processors are exercised with synthetic streams and offline recordings. These tests do not compile the Arduino sketch or prove electrical behaviour on the physical board. No fresh Arduino build or live Android hardware acceptance test is claimed by this repository release.
