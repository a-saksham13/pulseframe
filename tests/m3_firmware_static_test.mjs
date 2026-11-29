import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const firmware = await readFile(
  new URL('../firmware/PulseFrame_ESP32C3/PulseFrame_ESP32C3.ino', import.meta.url),
  'utf8'
);
const ble = await readFile(new URL('../docs/js/ble.js', import.meta.url), 'utf8');
const app = await readFile(new URL('../docs/js/app.js', import.meta.url), 'utf8');
const motion = await readFile(new URL('../docs/js/motion.js', import.meta.url), 'utf8');
const archive = await readFile(new URL('../firmware/PulseFrame_ESP32C3/OfflineArchive.h', import.meta.url), 'utf8');
const archiveJs = await readFile(new URL('../docs/js/offline-archive.js', import.meta.url), 'utf8');
const partitions = await readFile(new URL('../firmware/PulseFrame_ESP32C3/partitions.csv', import.meta.url), 'utf8');

// Shared I2C bus and expected sensor addresses.
assert.match(firmware, /PulseFrame v4\.2\.2 starting\.\.\./);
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
assert.match(firmware, /currentIndex == 0 && !ppgSyncSent/);
assert.match(firmware, /elapsedSinceStreamStartMs\(\)/);
assert.match(firmware, /if \(ppgSyncCharacteristic\) ppgSyncCharacteristic->setValue\("PPG_SYNC_V1"\)/);
assert.match(firmware, /imuStatusCharacteristic->setValue\(imuAvailable \? "IMU_READY" : "NO_IMU"\)/);

// Sampling target and MPU setup.
assert.match(firmware, /PPG_SAMPLE_RATE_HZ = 100/);
assert.match(firmware, /IMU_SAMPLE_RATE_HZ = 25/);
assert.match(firmware, /MPU6050_RANGE_4_G/);
assert.match(firmware, /MPU6050_RANGE_500_DEG/);
assert.match(firmware, /MPU6050_BAND_10_HZ/);
assert.match(firmware, /WARNING: MPU6050 not detected\. PPG-only mode remains available\./);
assert.match(firmware, /if \(!imuAvailable \|\| !recordingActive\) return;/);
assert.match(firmware, /accelerationToMilliG/);
assert.match(firmware, /gyroToDeciDps/);
assert.match(archive, /RAW_SLOTS = 30/);
assert.match(archive, /MEDIUM_SLOTS = 180/);
assert.match(archive, /MINUTE_SLOTS = 2500/);
assert.match(archive, /HOUR_SLOTS = 1500/);
assert.match(archive, /DAY_SLOTS = 5000/);
assert.match(archive, /uint32_t overflowCount\(\) \{ return _prefs\.getUInt\("overflow", 0\); \}/);
assert.match(archive, /writeU32\(&summaryPayload\[52\], originalPpgCount\)/);
assert.match(archive, /header\.flags = imuCount/);
assert.match(archive, /medium\.flags = rawHeader\.flags/);
assert.match(archive, /writeU32\(&summaryPayload\[8\], originalImuCount\)/);
assert.match(archive, /if \(imuCount > 250/);
assert.match(app, /updateSessionAndDeleteChunks/);
assert.match(app, /\['minute', 'hourly', 'daily'\]/);
assert.match(archive, /LittleFS\.begin\(firstFormat, .*spiffs/);
assert.match(partitions, /factory,\s+app,\s+factory,\s+0x10000,\s+0x1C0000/);
assert.match(partitions, /spiffs,\s+data, spiffs,\s+0x1D0000,\s+0x220000/);
assert.match(firmware, /archiveCapture = true/);
assert.match(firmware, /offlineArchive\.storeRaw/);
assert.match(firmware, /offlineCapturePayload/);
assert.match(firmware, /offlineArchive\.pinRecord\(info\.header\.recordId\)/);
assert.match(firmware, /offlineArchive\.unpinRecord\(archivePinnedRecordId\)/);
assert.match(firmware, /offlineCapturePayload/);
assert.match(archive, /_hourRetireScratch/);
assert.match(firmware, /const bool queued = archiveDataCharacteristic->notify\(data, length\)/);
assert.match(firmware, /if \(!sendArchiveFrame\(frame, sizeof\(frame\)\)\) return; \/\/ retry same payload frame/);
assert.match(firmware, /if \(!sendArchiveFrame\(endFrame, sizeof\(endFrame\)\)\) return; \/\/ don't release record until END is queued/);
assert.match(firmware, /queueArchiveResponse\(ackFrame, sizeof\(ackFrame\)\)/);
assert.match(firmware, /Archive ACK processed: record=/);
assert.match(firmware, /Archive backlog drained; live PPG\/IMU stream resumed/);
assert.match(firmware, /servicePendingArchiveResponse\(\)/);
assert.match(firmware, /ackFrame\[6\] = acknowledged \? 1 : 0/);
assert.match(archive, /skipPinned && _pinnedRecordId/);

// Browser must subscribe to sync and can recover a missed notification by readback.
assert.match(ble, /ppgSync: '9f7a0006-8f2b-4d9a-a3c1-6f5e2a1b0001'/);
assert.match(ble, /startNotifications\(\)[\s\S]*?ppgSyncAvailable = true/);
assert.match(ble, /ppgSyncCharacteristic\.readValue\(\)/);
assert.match(ble, /writeArchiveAck\(record\.recordId\)[\s\S]*?requestNextArchiveRecord\(\)/);
assert.match(ble, /resolveArchiveAck\(decoded\)/);
assert.match(ble, /Received offline block .*saving it on your phone/);
assert.match(ble, /confirming it with your glasses/);
assert.match(archiveJs, /Archive ACK confirmation/);
assert.match(ble, /refreshArchiveSyncTimeout\(\)[\s\S]*?60000/);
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

assert.match(firmware, /if \(command == 0x01 && clientConnected && !recordingActive\)[\s\S]*?beginStreaming\(epoch\);/);
assert.match(firmware, /if \(command == 0x01 && !archiveTxActive\)[\s\S]*?loadOldest/);
assert.match(firmware, /offlineArchive\.acknowledge\(acknowledgedId\)/);
assert.match(firmware, /uint8_t ackFrame\[7\] = \{0xA7, 0x06\}/);
assert.match(firmware, /0xA7, 0x05, 0x01/);
assert.match(firmware, /archiveCapture = false;[\s\S]*?streaming = true;/);
assert.doesNotMatch(firmware, /beginStreaming\(\);\s*beginStreaming\(\);/);
assert.match(firmware, /static void endStreaming\(\)[\s\S]*?drainPpgFifo\(true\);[\s\S]*?sendPpgPacket\(\);[\s\S]*?flushOfflineRawBlock\(\);[\s\S]*?recordingActive = false;[\s\S]*?updateArchiveStatus\(\);/);
assert.match(firmware, /if \(recordingActive\)[\s\S]*?active session .* continues recording to offline archive[\s\S]*?else[\s\S]*?device idle, no active recording/);
assert.match(firmware, /STOP command received; no active capture was running/);
assert.match(ble, /async stopStream\(\{ timeoutMs = 6000, pollIntervalMs = 100 \} = \{\}\)/);
assert.match(ble, /if \(!latest\.recordingActive && !latest\.archiveCaptureActive\) return latest/);
assert.match(app, /stopStatus = await state\.ble\.stopStream\(\)/);
assert.match(app, /Stop has not been confirmed by the glasses/);
assert.match(app, /deviceStopConfirmed = true/);
assert.match(app, /deviceArchiveWriteFailed/);

console.log('PulseFrame v4.2.2 firmware/BLE/app static contract checks: PASS');
