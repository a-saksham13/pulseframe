# Hardware and firmware

## Bill of materials

- Seeed Studio XIAO ESP32-C3 development board (4 MB flash).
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
| Firmware version | 4.2.2 |
| PPG sensor | MAX30102, RED + IR |
| PPG sample rate | 100 Hz nominal |
| IMU | MPU6050 |
| Accelerometer range | ±4 g |
| Gyroscope range | ±500 °/s |
| MPU6050 DLPF | 10 Hz |
| IMU sample rate | 25 Hz nominal |
| BLE device name | `PulseFrame` |
| Filesystem | LittleFS on partition label `spiffs` |
| Offline capture block | 10 seconds, at most 1,000 PPG and 250 IMU samples |

## Arduino dependencies and build layout

Install the following Arduino libraries:

- SparkFun MAX3010x Pulse and Proximity Sensor Library.
- NimBLE-Arduino 2.x.
- Adafruit MPU6050.
- Adafruit Unified Sensor.
- Adafruit BusIO.

Open `firmware/PulseFrame_ESP32C3/PulseFrame_ESP32C3.ino` in Arduino IDE. Keep `partitions.csv` beside the sketch; Arduino-ESP32 supports a sketch-local `partitions.csv` as a custom partition table. Build for the XIAO ESP32-C3 and confirm the resulting application fits the table's 1.75 MiB `factory` partition. The selected table allocates 2.125 MiB to the `spiffs` data partition mounted as LittleFS.

Changing the partition table requires reflashing the partition layout and may erase or invalidate previous archive data. Synchronise/export pending archive records before changing the table. The firmware does not provide a migration of existing archive files between partition layouts.

## Firmware acquisition and archive behaviour

During a normal BLE connection, the firmware streams PPG and IMU notifications to the browser. If a recording is active when the BLE connection is lost, acquisition continues into a 10-second RAM block and then to the LittleFS raw ring. Reconnecting exposes the archive GATT characteristics; the browser imports records and acknowledges each record only after its IndexedDB transaction commits.

The archive is progressively compacted when tiers fill:

- Recent raw: 100 Hz PPG and 25 Hz IMU.
- Medium: 25 Hz PPG (groups of four averaged) and approximately 5 Hz IMU.
- Older summary tiers: minute, hour and day buckets of optical distribution statistics and motion RMS values.

See [data management](DATA_MANAGEMENT.md) and [BLE protocol](../protocol/ble-protocol-v1.md) for tier capacities, archive framing, commit/ACK sequence and limitations. Summary tiers do not preserve pulse waveform morphology and do not produce HR, SpO₂ or respiration values.

## Stop confirmation and disconnect behaviour

The browser's Stop action writes control command `0x02`, then polls the 32-byte archive-status characteristic for up to six seconds. A session is finalized on the phone only after the same device session reports both `recordingActive = false` and `archiveCaptureActive = false`. A successful GATT write response alone is not treated as proof that sensor capture and the final block flush have completed.

If the device does not confirm the stopped state, the app keeps the session open and leaves Stop available for retry. Keep BLE connected while retrying; do not power off the board or assume the recording has stopped. On a successful Stop, Serial Monitor prints `Capture stopped: ...`. Disconnecting afterward should print `device idle, no active recording`. Disconnecting before Stop while a session is active should instead report that the active session continues recording to the offline archive.

If the final offline block cannot be committed, the device still stops acquisition but sets the archive-write-failure status flag and prints an explicit error. The phone marks the session's raw data as partial or unavailable rather than treating that stop as a fully saved recording.

## Restart and failure behaviour

Already committed archive blocks remain in LittleFS across a device restart. A partially filled RAM block (up to approximately 10 seconds) may be lost if power is removed before it is committed. A reboot while recording is marked as an interrupted session; acquisition does not automatically restart. Flash write failures and archive overflow are reported through device status and the browser UI. The daily summary ring overwrites the oldest daily summary once all of its slots are occupied, incrementing an overflow counter.

The device uses a 32-bit elapsed-millisecond clock field; a single uninterrupted session exceeding approximately 49.7 days would wrap that field. Recording sessions are expected to be far shorter.

## Validation status

The browser/firmware contracts, archive framing, CRC handling, phone-side de-duplication and retention logic are covered by automated tests. The `OfflineArchive.h` header was compiled with strict host-compiler warnings against local Arduino/LittleFS/Preferences shims and exercised through synthetic compaction; the `.ino` sketch has not been compiled against the official Arduino-ESP32 core. No board upload, long-duration capture, physical BLE disconnect/reconnect, controlled power-loss test, flash-wear test or sustained throughput test has been completed. These remain required hardware validation tasks.
