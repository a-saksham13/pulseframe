import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const firmware = await readFile(
  new URL('../firmware/PulseFrame_ESP32C3/PulseFrame_ESP32C3.ino', import.meta.url),
  'utf8'
);

// Shared I2C bus and expected sensor addresses.
assert.match(firmware, /Wire\.begin\(PIN_SDA, PIN_SCL\)/);
assert.match(firmware, /static constexpr int PIN_SDA = D4/);
assert.match(firmware, /static constexpr int PIN_SCL = D5/);
assert.match(firmware, /ppg\.begin\(Wire, I2C_SPEED_STANDARD\)/);
assert.match(firmware, /mpu\.begin\(0x68, &Wire\)/);

// PPG v1 remains unchanged and IMU has its own protocol/characteristics.
assert.match(firmware, /RAW_UUID\s*=\s*"9f7a0002-8f2b-4d9a-a3c1-6f5e2a1b0001"/);
assert.match(firmware, /IMU_UUID\s*=\s*"9f7a0004-8f2b-4d9a-a3c1-6f5e2a1b0001"/);
assert.match(firmware, /IMU_STATUS_UUID\s*=\s*"9f7a0005-8f2b-4d9a-a3c1-6f5e2a1b0001"/);
assert.match(firmware, /imuStatusCharacteristic->setValue\(imuAvailable \? "IMU_READY" : "NO_IMU"\)/);

// Sampling target and MPU setup.
assert.match(firmware, /PPG_SAMPLE_RATE_HZ = 100/);
assert.match(firmware, /IMU_SAMPLE_RATE_HZ = 25/);
assert.match(firmware, /MPU6050_RANGE_4_G/);
assert.match(firmware, /MPU6050_RANGE_500_DEG/);
assert.match(firmware, /MPU6050_BAND_10_HZ/);

// MPU is optional; PPG remains operational if the MPU is not found.
assert.match(firmware, /WARNING: MPU6050 not detected\. PPG-only mode remains available\./);
assert.match(firmware, /if \(!imuAvailable \|\| !imuCharacteristic/);

// Conversion units must match the documented IMU protocol.
assert.match(firmware, /accelerationToMilliG/);
assert.match(firmware, /gyroToDeciDps/);
assert.match(firmware, /elapsedMs/);

console.log('M3 firmware static contract checks: PASS');
