import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const firmware = await readFile(
  new URL('../firmware/PulseFrame_ESP32C3/PulseFrame_ESP32C3.ino', import.meta.url),
  'utf8'
);
const ble = await readFile(new URL('../docs/js/ble.js', import.meta.url), 'utf8');
const app = await readFile(new URL('../docs/js/app.js', import.meta.url), 'utf8');
const motion = await readFile(new URL('../docs/js/motion.js', import.meta.url), 'utf8');

// Shared I2C bus and expected sensor addresses.
assert.match(firmware, /PulseFrame M3\.0\.3 starting\.\.\./);
assert.match(firmware, /Wire\.begin\(PIN_SDA, PIN_SCL\)/);
assert.match(firmware, /static constexpr int PIN_SDA = D4/);
assert.match(firmware, /static constexpr int PIN_SCL = D5/);
assert.match(firmware, /ppg\.begin\(Wire, I2C_SPEED_STANDARD\)/);
assert.match(firmware, /mpu\.begin\(0x68, &Wire\)/);

// PPG v1 stays unchanged; IMU and shared-clock PPG-sync are additive.
assert.match(firmware, /RAW_UUID\s*=\s*"9f7a0002-8f2b-4d9a-a3c1-6f5e2a1b0001"/);
assert.match(firmware, /IMU_UUID\s*=\s*"9f7a0004-8f2b-4d9a-a3c1-6f5e2a1b0001"/);
assert.match(firmware, /IMU_STATUS_UUID\s*=\s*"9f7a0005-8f2b-4d9a-a3c1-6f5e2a1b0001"/);
assert.match(firmware, /PPG_SYNC_UUID\s*=\s*"9f7a0006-8f2b-4d9a-a3c1-6f5e2a1b0001"/);
assert.match(firmware, /ppgSyncCharacteristic = service->createCharacteristic\([\s\S]*?PPG_SYNC_UUID,[\s\S]*?NIMBLE_PROPERTY::READ \| NIMBLE_PROPERTY::NOTIFY/);
assert.match(firmware, /ppgSyncCharacteristic->setValue\(ppgSyncPacket, sizeof\(ppgSyncPacket\)\)/);
assert.match(firmware, /ppgSyncCharacteristic->notify\(ppgSyncPacket, sizeof\(ppgSyncPacket\)\)/);
assert.match(firmware, /ppgSampleIndex == 0 && !ppgSyncSent/);
assert.match(firmware, /firstSampleElapsedMs = \(micros\(\) - streamStartMicros\) \/ 1000UL/);
assert.match(firmware, /if \(ppgSyncCharacteristic\) ppgSyncCharacteristic->setValue\("PPG_SYNC_V1"\)/);
assert.match(firmware, /imuStatusCharacteristic->setValue\(imuAvailable \? "IMU_READY" : "NO_IMU"\)/);

// Sampling target and MPU setup.
assert.match(firmware, /PPG_SAMPLE_RATE_HZ = 100/);
assert.match(firmware, /IMU_SAMPLE_RATE_HZ = 25/);
assert.match(firmware, /MPU6050_RANGE_4_G/);
assert.match(firmware, /MPU6050_RANGE_500_DEG/);
assert.match(firmware, /MPU6050_BAND_10_HZ/);
assert.match(firmware, /WARNING: MPU6050 not detected\. PPG-only mode remains available\./);
assert.match(firmware, /if \(!imuAvailable \|\| !imuCharacteristic/);
assert.match(firmware, /accelerationToMilliG/);
assert.match(firmware, /gyroToDeciDps/);

// Browser must subscribe to sync and can recover a missed notification by readback.
assert.match(ble, /ppgSync: '9f7a0006-8f2b-4d9a-a3c1-6f5e2a1b0001'/);
assert.match(ble, /startNotifications\(\)[\s\S]*?ppgSyncAvailable = true/);
assert.match(ble, /ppgSyncCharacteristic\.readValue\(\)/);
assert.match(ble, /decodePpgSyncPacket/);
assert.match(app, /firmware_shared_stream_clock_v1/);
assert.match(app, /motionCalibrationInProgress[\s\S]*?restartCalibration\(\)/);
assert.match(app, /pendingPpgMotionAssociations/);
assert.match(app, /hasFutureMotionBracket\(item\.elapsedMs, latest, IMU_FUTURE_WAIT_MS, force\)/);
assert.match(app, /associateNearestMotionSample\(targetElapsedMs, state\.motionHistory, MAX_PPG_IMU_ASSOCIATION_MS\)/);
assert.match(app, /MAX_PPG_IMU_ASSOCIATION_MS = 65/);
assert.doesNotMatch(app, /associateNearestMotionSample\(ppgElapsedMs, state\.motionHistory/);
assert.match(app, /session\?\.ppgSyncReceived/);
assert.match(app, /pendingPpgMetricAssociations/);
assert.match(app, /motionAssociationStatus/);
assert.match(motion, /session_stationary_calibration/);
assert.match(motion, /stationaryAccelLimitMg: 20\.0/);
assert.match(motion, /stationaryGyroLimitDps: 2\.0/);
assert.match(motion, /CALIBRATION_MAX_ACCEL_MAD_MG = 3\.0/);
assert.match(motion, /CALIBRATION_MAX_GYRO_MAD_DPS = 0\.25/);
assert.doesNotMatch(app, /state\.motionProcessor\.reset\(\);\s*state\.ppgStreamOffsetMs = null/);

assert.match(firmware, /if \(command == 0x01 && clientConnected && !streaming\)[\s\S]*?beginStreaming\(\);\s*\}/);
assert.doesNotMatch(firmware, /beginStreaming\(\);\s*beginStreaming\(\);/);
assert.match(firmware, /static void endStreaming\(\)[\s\S]*?drainPpgFifo\(true\);[\s\S]*?sendPpgPacket\(\);[\s\S]*?streaming = false/);

console.log('M3.0.4 firmware/BLE/app static contract checks: PASS');
