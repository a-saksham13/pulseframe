/*
  PulseFrame v4.2.2 — confirmed Stop state and tiered offline archive
  Board: Seeed XIAO ESP32-C3
  Sensors:
    - MAX30102 (0x57) via SparkFun MAX3010x Sensor Library
    - MPU6050 / GY-521 (0x68) via Adafruit_MPU6050
  BLE stack: NimBLE-Arduino 2.x

  Shared I2C bus:
    SDA = D4, SCL = D5, 3V3 and GND shared by both sensors.

  BLE GATT service: 9f7a0001-8f2b-4d9a-a3c1-6f5e2a1b0001
  Raw PPG characteristic: 9f7a0002-8f2b-4d9a-a3c1-6f5e2a1b0001 (notify)
  Control characteristic: 9f7a0003-8f2b-4d9a-a3c1-6f5e2a1b0001 (write)
  IMU characteristic: 9f7a0004-8f2b-4d9a-a3c1-6f5e2a1b0001 (notify)
  IMU status: 9f7a0005-8f2b-4d9a-a3c1-6f5e2a1b0001 (read)
  PPG stream sync: 9f7a0006-8f2b-4d9a-a3c1-6f5e2a1b0001 (notify)

  Control payload:
    0x01 = start PPG + IMU streaming
    0x02 = stop PPG + IMU streaming

  PPG protocol remains v1 and is byte-compatible with M2.5.x:
    'P', version=1, sample_count, reserved, first_sample_index (u32 LE),
    followed by 1 or 2 [RED u18 LE, IR u18 LE] samples.
    20-byte maximum notification; 2 PPG samples per packet.

  IMU protocol v1 (20 bytes; one sample per notification):
    byte 0      : 'I' (0x49)
    byte 1      : IMU packet version (1)
    byte 2      : flags (bit 0 = IMU data valid; currently 1)
    byte 3      : reserved (0)
    bytes 4..7  : elapsed milliseconds since stream start (uint32 LE)
    bytes 8..13 : accel X/Y/Z, signed int16, milli-g (mg)
    bytes 14..19: gyro X/Y/Z, signed int16, 0.1 degree/second

  IMU sampling/transmission: 25 Hz. PPG sampling: 100 Hz.
  Offline archive protocol v1 adds fixed LittleFS ring tiers and ACK-after-phone-commit.
  PPG sync protocol v1 (8 bytes): 'T', version=1, 2 reserved bytes,
    first PPG sample elapsed milliseconds since shared stream start (u32 LE).
  This lets the browser align the PPG sample-index timeline with IMU elapsed_ms.
  It is not a precision synchronization scheme for PTT.
*/

#include <Arduino.h>
#include <Wire.h>
#include <math.h>
#include <esp_timer.h>
#include <string>
#include "MAX30105.h"
#include <Adafruit_MPU6050.h>
#include <Adafruit_Sensor.h>
#include <NimBLEDevice.h>
#include <Preferences.h>
#include "OfflineArchive.h"

// -------------------- Hardware --------------------
static constexpr int PIN_SDA = D4;
static constexpr int PIN_SCL = D5;
static constexpr uint16_t PPG_SAMPLE_RATE_HZ = 100;
static constexpr uint16_t IMU_SAMPLE_RATE_HZ = 25;
static constexpr uint32_t IMU_PERIOD_US = 1000000UL / IMU_SAMPLE_RATE_HZ;
static constexpr float STANDARD_GRAVITY = 9.80665f;

MAX30105 ppg;
Adafruit_MPU6050 mpu;
bool imuAvailable = false;

// -------------------- BLE UUIDs --------------------
static const char* BLE_DEVICE_NAME = "PulseFrame";
static const char* SERVICE_UUID = "9f7a0001-8f2b-4d9a-a3c1-6f5e2a1b0001";
static const char* RAW_UUID     = "9f7a0002-8f2b-4d9a-a3c1-6f5e2a1b0001";
static const char* CONTROL_UUID = "9f7a0003-8f2b-4d9a-a3c1-6f5e2a1b0001";
static const char* IMU_UUID     = "9f7a0004-8f2b-4d9a-a3c1-6f5e2a1b0001";
static const char* IMU_STATUS_UUID = "9f7a0005-8f2b-4d9a-a3c1-6f5e2a1b0001";
static const char* PPG_SYNC_UUID = "9f7a0006-8f2b-4d9a-a3c1-6f5e2a1b0001";
static const char* ARCHIVE_CONTROL_UUID = "9f7a0007-8f2b-4d9a-a3c1-6f5e2a1b0001";
static const char* ARCHIVE_DATA_UUID = "9f7a0008-8f2b-4d9a-a3c1-6f5e2a1b0001";
static const char* ARCHIVE_STATUS_UUID = "9f7a0009-8f2b-4d9a-a3c1-6f5e2a1b0001";

NimBLEServer* bleServer = nullptr;
NimBLECharacteristic* rawCharacteristic = nullptr;
NimBLECharacteristic* controlCharacteristic = nullptr;
NimBLECharacteristic* imuCharacteristic = nullptr;
NimBLECharacteristic* imuStatusCharacteristic = nullptr;
NimBLECharacteristic* ppgSyncCharacteristic = nullptr;
NimBLECharacteristic* archiveControlCharacteristic = nullptr;
NimBLECharacteristic* archiveDataCharacteristic = nullptr;
NimBLECharacteristic* archiveStatusCharacteristic = nullptr;

OfflineArchive offlineArchive;
Preferences devicePreferences;
static bool recordingActive = false;
static bool archiveCapture = false;
static bool previousSessionInterrupted = false;
static bool archiveWriteFailed = false;
static uint32_t deviceSessionId = 0;
static uint64_t sessionStartedAtEpochMs = 0;
static uint32_t archiveOverflowCount = 0;

volatile bool clientConnected = false;
volatile bool streaming = false;

// Explicit prototypes keep the firmware independently syntax-checkable as C++
// and avoid relying solely on Arduino sketch prototype generation.
static void updateArchiveStatus();
static bool flushOfflineRawBlock();

class PulseFrameServerCallbacks : public NimBLEServerCallbacks {
  void onConnect(NimBLEServer* server, NimBLEConnInfo& connInfo) override {
    clientConnected = true;
    if (recordingActive) {
      streaming = false;
      archiveCapture = true;
    }
    updateArchiveStatus();
    Serial.println("BLE client connected; offline archive sync is available");
  }

  void onDisconnect(NimBLEServer* server, NimBLEConnInfo& connInfo, int reason) override {
    clientConnected = false;
    streaming = false;
    if (recordingActive) {
      archiveCapture = true;
      updateArchiveStatus();
      Serial.printf(
        "BLE client disconnected (reason %d); active session %lu continues recording to offline archive\n",
        reason, static_cast<unsigned long>(deviceSessionId)
      );
    } else {
      archiveCapture = false;
      updateArchiveStatus();
      Serial.printf("BLE client disconnected (reason %d); device idle, no active recording\n", reason);
    }
    NimBLEDevice::startAdvertising();
  }
};

PulseFrameServerCallbacks serverCallbacks;

// -------------------- Stream clocks and packet state --------------------
static uint32_t ppgSampleIndex = 0;
static uint64_t streamStartMicros = 0;
static uint32_t nextImuSampleMicros = 0;
static uint32_t imuSampleCount = 0;
static bool ppgSyncSent = false;

static uint32_t firstPpgIndexInPacket = 0;
static uint8_t ppgSamplesInPacket = 0;
static uint8_t ppgPacket[20];
static uint8_t imuPacket[20];
static uint8_t ppgSyncPacket[8];

// Ten-second raw capture block. PPG is stored as two u18 values; each IMU row
// is elapsed_ms plus six int16 axes, matching IMU protocol v1.
static constexpr uint16_t RAW_BLOCK_PPG_MAX = 1000;
static constexpr uint16_t RAW_BLOCK_IMU_MAX = 250;
struct OfflineImuRow {
  uint32_t elapsedMs;
  int16_t axMg, ayMg, azMg;
  int16_t gxDpsX10, gyDpsX10, gzDpsX10;
};
static uint32_t offlineRed[RAW_BLOCK_PPG_MAX];
static uint32_t offlineIr[RAW_BLOCK_PPG_MAX];
static OfflineImuRow offlineImu[RAW_BLOCK_IMU_MAX];
static uint16_t offlinePpgCount = 0;
static uint16_t offlineImuCount = 0;
static uint32_t offlineFirstPpgIndex = 0;
static uint32_t offlineFirstElapsedMs = 0;
static uint32_t ppgStreamOffsetMs = 0;
static uint8_t offlinePayload[OfflineArchive::MAX_PAYLOAD_BYTES]; // In-flight BLE transmit buffer.
static uint8_t offlineCapturePayload[OfflineArchive::MAX_PAYLOAD_BYTES]; // New samples being committed to flash.

// The archive transmitter is a non-blocking state machine. It attempts one
// 20-byte BLE frame at the configured pacing interval; sensor acquisition
// continues, and rejected notifications are retried without advancing.
static bool archiveTxActive = false;
static uint32_t archivePinnedRecordId = 0;
static OfflineArchive::RecordInfo archiveTxInfo{};
static uint16_t archiveTxDataFrame = 0;
static uint16_t archiveTxDataFrameCount = 0;
static uint32_t archiveTxCrc = 0;
static uint32_t lastArchiveNotifyMs = 0;
static uint32_t archiveNotifySuccessCount = 0;
static uint32_t archiveNotifyFailureCount = 0;
static uint32_t archiveLastBackpressureLogMs = 0;
static uint8_t archivePendingResponse[20] = {0};
static uint8_t archivePendingResponseLength = 0;
static constexpr uint32_t ARCHIVE_NOTIFY_INTERVAL_MS = 8;
static constexpr uint32_t ARCHIVE_RESPONSE_RETRY_INTERVAL_MS = 12;
static uint32_t archiveLastResponseRetryMs = 0;

static uint32_t elapsedSinceStreamStartMs() {
  const uint64_t now = static_cast<uint64_t>(esp_timer_get_time());
  return static_cast<uint32_t>((now - streamStartMicros) / 1000ULL);
}

static void writeU32LE(uint8_t* dest, uint32_t value) {
  dest[0] = static_cast<uint8_t>(value & 0xFF);
  dest[1] = static_cast<uint8_t>((value >> 8) & 0xFF);
  dest[2] = static_cast<uint8_t>((value >> 16) & 0xFF);
  dest[3] = static_cast<uint8_t>((value >> 24) & 0xFF);
}

static uint32_t readU32LE(const uint8_t* src) {
  return static_cast<uint32_t>(src[0]) | (static_cast<uint32_t>(src[1]) << 8)
    | (static_cast<uint32_t>(src[2]) << 16) | (static_cast<uint32_t>(src[3]) << 24);
}

static void writeI16LE(uint8_t* dest, int16_t value) {
  const uint16_t raw = static_cast<uint16_t>(value);
  dest[0] = static_cast<uint8_t>(raw & 0xFF);
  dest[1] = static_cast<uint8_t>((raw >> 8) & 0xFF);
}

static int16_t clampToI16(long value) {
  if (value > 32767L) return 32767;
  if (value < -32768L) return -32768;
  return static_cast<int16_t>(value);
}

static int16_t accelerationToMilliG(float metresPerSecondSquared) {
  const long value = lroundf((metresPerSecondSquared / STANDARD_GRAVITY) * 1000.0f);
  return clampToI16(value);
}

static int16_t gyroToDeciDps(float radiansPerSecond) {
  const float degreesPerSecond = radiansPerSecond * (180.0f / PI);
  const long value = lroundf(degreesPerSecond * 10.0f);
  return clampToI16(value);
}

static void resetPpgPacket() {
  ppgPacket[0] = 0x50;  // 'P'
  ppgPacket[1] = 0x01;  // existing PPG protocol v1
  ppgPacket[2] = 0;
  ppgPacket[3] = 0;
  ppgSamplesInPacket = 0;
}

static void packU18LE(uint8_t* dest, uint32_t value) {
  value &= 0x3FFFFUL;
  dest[0] = static_cast<uint8_t>(value & 0xFF);
  dest[1] = static_cast<uint8_t>((value >> 8) & 0xFF);
  dest[2] = static_cast<uint8_t>((value >> 16) & 0x03);
}

static void sendPpgPacket() {
  if (ppgSamplesInPacket == 0 || rawCharacteristic == nullptr) return;

  ppgPacket[2] = ppgSamplesInPacket;
  writeU32LE(&ppgPacket[4], firstPpgIndexInPacket);
  const size_t packetLength = 8 + (static_cast<size_t>(ppgSamplesInPacket) * 6);

  if (clientConnected && streaming) {
    rawCharacteristic->notify(ppgPacket, packetLength);
  }
  resetPpgPacket();
}

static void sendPpgStreamSync(uint32_t firstSampleElapsedMs, bool force = false) {
  if (!ppgSyncCharacteristic || (ppgSyncSent && !force)) return;
  ppgSyncPacket[0] = 0x54;
  ppgSyncPacket[1] = 0x01;
  ppgSyncPacket[2] = 0x00;
  ppgSyncPacket[3] = 0x00;
  writeU32LE(&ppgSyncPacket[4], firstSampleElapsedMs);
  ppgSyncCharacteristic->setValue(ppgSyncPacket, sizeof(ppgSyncPacket));
  if (clientConnected && streaming) ppgSyncCharacteristic->notify(ppgSyncPacket, sizeof(ppgSyncPacket));
  ppgSyncSent = true;
}

static void appendPpgSample(uint32_t red, uint32_t ir) {
  if (!recordingActive) return;

  const uint32_t currentIndex = ppgSampleIndex;
  const uint32_t elapsedMs = elapsedSinceStreamStartMs();
  if (currentIndex == 0 && !ppgSyncSent) {
    ppgStreamOffsetMs = elapsedMs;
    sendPpgStreamSync(elapsedMs);
  }

  if (archiveCapture) {
    if (offlinePpgCount == 0) {
      offlineFirstPpgIndex = currentIndex;
      offlineFirstElapsedMs = elapsedMs;
    }
    if (offlinePpgCount < RAW_BLOCK_PPG_MAX) {
      offlineRed[offlinePpgCount] = red;
      offlineIr[offlinePpgCount] = ir;
      offlinePpgCount++;
    }
  }

  if (clientConnected && streaming) {
    if (ppgSamplesInPacket == 0) firstPpgIndexInPacket = currentIndex;
    const size_t offset = 8 + (static_cast<size_t>(ppgSamplesInPacket) * 6);
    packU18LE(&ppgPacket[offset], red);
    packU18LE(&ppgPacket[offset + 3], ir);
    ppgSamplesInPacket++;
    if (ppgSamplesInPacket >= 2) sendPpgPacket();
  }

  ppgSampleIndex++;
  if (archiveCapture && offlinePpgCount >= RAW_BLOCK_PPG_MAX) flushOfflineRawBlock();
}

static void drainPpgFifo(bool keepSamples) {
  ppg.check();
  while (ppg.available()) {
    const uint32_t red = ppg.getFIFORed();
    const uint32_t ir = ppg.getFIFOIR();
    if (keepSamples) appendPpgSample(red, ir);
    ppg.nextSample();
  }
}

static void sendImuSample() {
  if (!imuAvailable || !recordingActive) return;

  sensors_event_t accelEvent, gyroEvent, temperatureEvent;
  if (!mpu.getEvent(&accelEvent, &gyroEvent, &temperatureEvent)) return;

  const uint32_t elapsedMs = elapsedSinceStreamStartMs();
  const int16_t ax = accelerationToMilliG(accelEvent.acceleration.x);
  const int16_t ay = accelerationToMilliG(accelEvent.acceleration.y);
  const int16_t az = accelerationToMilliG(accelEvent.acceleration.z);
  const int16_t gx = gyroToDeciDps(gyroEvent.gyro.x);
  const int16_t gy = gyroToDeciDps(gyroEvent.gyro.y);
  const int16_t gz = gyroToDeciDps(gyroEvent.gyro.z);

  if (archiveCapture && offlineImuCount < RAW_BLOCK_IMU_MAX) {
    offlineImu[offlineImuCount++] = { elapsedMs, ax, ay, az, gx, gy, gz };
  }

  if (clientConnected && streaming && imuCharacteristic) {
    imuPacket[0] = 0x49;
    imuPacket[1] = 0x01;
    imuPacket[2] = 0x01;
    imuPacket[3] = 0x00;
    writeU32LE(&imuPacket[4], elapsedMs);
    writeI16LE(&imuPacket[8], ax);
    writeI16LE(&imuPacket[10], ay);
    writeI16LE(&imuPacket[12], az);
    writeI16LE(&imuPacket[14], gx);
    writeI16LE(&imuPacket[16], gy);
    writeI16LE(&imuPacket[18], gz);
    imuCharacteristic->notify(imuPacket, sizeof(imuPacket));
  }
  imuSampleCount++;
  if (archiveCapture && (offlinePpgCount >= RAW_BLOCK_PPG_MAX || offlineImuCount >= RAW_BLOCK_IMU_MAX)) flushOfflineRawBlock();
}

static void serviceImuSchedule() {
  if (!recordingActive || !imuAvailable) return;

  const uint32_t now = micros();
  if (static_cast<int32_t>(now - nextImuSampleMicros) < 0) return;
  if (static_cast<uint32_t>(now - nextImuSampleMicros) > 2UL * IMU_PERIOD_US) {
    nextImuSampleMicros = now + IMU_PERIOD_US;
  } else {
    nextImuSampleMicros += IMU_PERIOD_US;
  }
  sendImuSample();
}

static void writeU64LE(uint8_t* dest, uint64_t value) {
  for (uint8_t i = 0; i < 8; i++) dest[i] = static_cast<uint8_t>(value >> (8 * i));
}

static void resetOfflineRawBlock() {
  offlinePpgCount = 0;
  offlineImuCount = 0;
  offlineFirstPpgIndex = ppgSampleIndex;
  offlineFirstElapsedMs = elapsedSinceStreamStartMs();
}

static bool flushOfflineRawBlock() {
  if (!archiveCapture || (offlinePpgCount == 0 && offlineImuCount == 0)) return true;
  if (archiveWriteFailed) return false;
  if (!offlineArchive.available()) {
    archiveWriteFailed = true;
    Serial.println("ERROR: Offline archive not available; pending RAM block cannot be committed.");
    updateArchiveStatus();
    return false;
  }
  size_t out = 0;
  for (uint16_t i = 0; i < offlinePpgCount; i++) {
    packU18LE(&offlineCapturePayload[out], offlineRed[i]);
    packU18LE(&offlineCapturePayload[out + 3], offlineIr[i]);
    out += 6;
  }
  for (uint16_t i = 0; i < offlineImuCount; i++) {
    const OfflineImuRow& row = offlineImu[i];
    writeU32LE(&offlineCapturePayload[out], row.elapsedMs); out += 4;
    writeI16LE(&offlineCapturePayload[out], row.axMg); out += 2;
    writeI16LE(&offlineCapturePayload[out], row.ayMg); out += 2;
    writeI16LE(&offlineCapturePayload[out], row.azMg); out += 2;
    writeI16LE(&offlineCapturePayload[out], row.gxDpsX10); out += 2;
    writeI16LE(&offlineCapturePayload[out], row.gyDpsX10); out += 2;
    writeI16LE(&offlineCapturePayload[out], row.gzDpsX10); out += 2;
  }
  const bool ok = offlineArchive.storeRaw(deviceSessionId, sessionStartedAtEpochMs,
    offlineFirstElapsedMs, offlineFirstPpgIndex, ppgStreamOffsetMs,
    offlinePpgCount, offlineImuCount, offlineCapturePayload, static_cast<uint16_t>(out));
  if (!ok) {
    archiveWriteFailed = true;
    Serial.println("ERROR: Could not commit raw data block to LittleFS.");
    updateArchiveStatus();
    return false;
  }
  resetOfflineRawBlock();
  archiveOverflowCount = offlineArchive.overflowCount();
  return true;
}

static void updateArchiveStatus() {
  if (!archiveStatusCharacteristic) return;
  uint8_t status[32] = {0};
  status[0] = 0x53; status[1] = 0x01;
  uint8_t flags = 0;
  if (recordingActive) flags |= 0x01;
  if (archiveCapture) flags |= 0x02;
  if (previousSessionInterrupted) flags |= 0x04;
  if (imuAvailable) flags |= 0x08;
  if (archiveWriteFailed) flags |= 0x10;
  status[2] = flags;
  writeU32LE(&status[4], deviceSessionId);
  writeU64LE(&status[8], sessionStartedAtEpochMs);
  writeU32LE(&status[16], ppgStreamOffsetMs);
  writeU32LE(&status[20], ppgSampleIndex);
  writeU32LE(&status[24], imuSampleCount);
  writeU32LE(&status[28], archiveOverflowCount);
  archiveStatusCharacteristic->setValue(status, sizeof(status));
}

static void beginStreaming(uint64_t startedAtEpochMs) {
  if (recordingActive) return;
  drainPpgFifo(false);
  deviceSessionId = offlineArchive.nextSessionId();
  sessionStartedAtEpochMs = startedAtEpochMs;
  devicePreferences.putUInt("session", deviceSessionId);
  devicePreferences.putULong64("epoch", sessionStartedAtEpochMs);
  devicePreferences.putBool("active", true);
  previousSessionInterrupted = false;
  archiveWriteFailed = false;
  ppgSampleIndex = 0;
  imuSampleCount = 0;
  ppgSyncSent = false;
  ppgStreamOffsetMs = 0;
  if (ppgSyncCharacteristic) ppgSyncCharacteristic->setValue("PPG_SYNC_V1");
  resetPpgPacket();
  recordingActive = true;
  archiveCapture = false;
  streamStartMicros = static_cast<uint64_t>(esp_timer_get_time());
  nextImuSampleMicros = micros() + IMU_PERIOD_US;
  resetOfflineRawBlock();
  streaming = clientConnected;
  Serial.printf("PPG + IMU capture started; device session %lu\n", static_cast<unsigned long>(deviceSessionId));
  updateArchiveStatus();
}

static void endStreaming() {
  // Drain and send the final live PPG packet before changing the device state.
  // If this was an offline capture, commit its final partial block before Stop
  // is acknowledged by the readable archive-status characteristic.
  drainPpgFifo(true);
  sendPpgPacket();
  bool finalBlockSaved = true;
  if (archiveCapture) finalBlockSaved = flushOfflineRawBlock();

  streaming = false;
  archiveCapture = false;
  recordingActive = false;
  const size_t activeFlagWrite = devicePreferences.putBool("active", false);
  if (!finalBlockSaved) {
    archiveWriteFailed = true;
    Serial.println("ERROR: Stop completed, but the final offline block was not committed to LittleFS.");
  }
  if (activeFlagWrite == 0) {
    Serial.println("WARNING: Could not persist the inactive recording flag to Preferences.");
  }
  Serial.printf("Capture stopped: %lu PPG samples, %lu IMU samples; final offline block %s\n",
                static_cast<unsigned long>(ppgSampleIndex),
                static_cast<unsigned long>(imuSampleCount),
                finalBlockSaved ? "saved/not required" : "FAILED");
  updateArchiveStatus();
}

static void processControlCommand() {
  if (!controlCharacteristic) return;
  std::string value = controlCharacteristic->getValue();
  if (value.empty()) return;
  const uint8_t command = static_cast<uint8_t>(value[0]);
  if (command == 0x01 && clientConnected && !recordingActive) {
    uint64_t epoch = 0;
    if (value.size() >= 9) {
      for (uint8_t i = 0; i < 8; i++) epoch |= static_cast<uint64_t>(static_cast<uint8_t>(value[i + 1])) << (8 * i);
    }
    beginStreaming(epoch);
  } else if (command == 0x02) {
    if (recordingActive) {
      Serial.printf("STOP command received for device session %lu\n", static_cast<unsigned long>(deviceSessionId));
      endStreaming();
    } else {
      Serial.println("STOP command received; no active capture was running.");
      updateArchiveStatus();
    }
  }
  controlCharacteristic->setValue("0");
}

static bool sendArchiveFrame(const uint8_t* data, size_t length) {
  if (!archiveDataCharacteristic || !clientConnected) return false;
  // NimBLE notify() reports whether the stack accepted the notification.
  // Advancing the archive frame when it returns false silently corrupts the
  // browser's reassembled record. Keep the current frame and retry instead.
  const bool queued = archiveDataCharacteristic->notify(data, length);
  if (queued) {
    archiveNotifySuccessCount++;
    return true;
  }

  archiveNotifyFailureCount++;
  const uint32_t nowMs = millis();
  if (archiveNotifyFailureCount == 1 ||
      static_cast<uint32_t>(nowMs - archiveLastBackpressureLogMs) >= 2000) {
    archiveLastBackpressureLogMs = nowMs;
    Serial.printf("Archive BLE backpressure: queued=%lu retries=%lu; frame retained for retry\n",
      static_cast<unsigned long>(archiveNotifySuccessCount),
      static_cast<unsigned long>(archiveNotifyFailureCount));
  }
  return false;
}

static void queueArchiveResponse(const uint8_t* data, uint8_t length) {
  if (length == 0 || length > sizeof(archivePendingResponse)) return;
  memcpy(archivePendingResponse, data, length);
  archivePendingResponseLength = length;
  archiveLastResponseRetryMs = 0;
}

static void servicePendingArchiveResponse() {
  if (!archivePendingResponseLength || !clientConnected) return;
  const uint32_t nowMs = millis();
  if (static_cast<uint32_t>(nowMs - archiveLastResponseRetryMs) < ARCHIVE_RESPONSE_RETRY_INTERVAL_MS) return;
  archiveLastResponseRetryMs = nowMs;
  if (sendArchiveFrame(archivePendingResponse, archivePendingResponseLength)) {
    archivePendingResponseLength = 0;
  }
}

static void processArchiveControlCommand() {
  if (!archiveControlCharacteristic) return;
  std::string value = archiveControlCharacteristic->getValue();
  if (value.empty()) return;
  const uint8_t command = static_cast<uint8_t>(value[0]);
  if (command == 0x02 && value.size() >= 5) {
    uint8_t bytes[4];
    for (uint8_t i = 0; i < 4; i++) bytes[i] = static_cast<uint8_t>(value[i + 1]);
    const uint32_t acknowledgedId = readU32LE(bytes);
    const bool acknowledged = offlineArchive.acknowledge(acknowledgedId);
    offlineArchive.unpinRecord(acknowledgedId);
    if (archivePinnedRecordId == acknowledgedId) archivePinnedRecordId = 0;
    uint8_t ackFrame[7] = {0xA7, 0x06};
    writeU32LE(&ackFrame[2], acknowledgedId);
    ackFrame[6] = acknowledged ? 1 : 0;
    queueArchiveResponse(ackFrame, sizeof(ackFrame));
    Serial.printf("Archive ACK processed: record=%lu result=%s\n",
      static_cast<unsigned long>(acknowledgedId), acknowledged ? "deleted" : "not-found");
    archiveOverflowCount = offlineArchive.overflowCount();
    updateArchiveStatus();
  } else if (command == 0x01 && !archiveTxActive) {
    // Drain committed backlog before flushing the currently accumulating RAM
    // block. Flushing on every GET_NEXT would turn a long run of small summary
    // records into hundreds of tiny raw-tier records and waste ring capacity.
    OfflineArchive::RecordInfo info{};
    bool haveRecord = offlineArchive.loadOldest(info, offlinePayload, sizeof(offlinePayload));
    if (!haveRecord && archiveCapture && recordingActive &&
        (offlinePpgCount > 0 || offlineImuCount > 0)) {
      // The committed backlog is drained. Commit the final partial block once,
      // then resume live notifications immediately while that final block is
      // transferred. The browser queues those live packets until archive ACKs
      // finish, avoiding both tiny repeated blocks and a reconnect data gap.
      if (!flushOfflineRawBlock()) {
        updateArchiveStatus();
        uint8_t errorFrame[3] = {0xA7, 0x05, 0x01}; // durable write failed
        queueArchiveResponse(errorFrame, sizeof(errorFrame));
        archiveControlCharacteristic->setValue("0");
        return;
      }
      archiveCapture = false;
      streaming = true;
      nextImuSampleMicros = micros() + IMU_PERIOD_US;
      resetPpgPacket();
      sendPpgStreamSync(ppgStreamOffsetMs, true);
      haveRecord = offlineArchive.loadOldest(info, offlinePayload, sizeof(offlinePayload));
    }
    if (haveRecord) {
      archiveTxInfo = info;
      offlineArchive.pinRecord(info.header.recordId);
      archivePinnedRecordId = info.header.recordId;
      archiveTxDataFrame = 0;
      archiveTxDataFrameCount = (info.header.payloadLength + 15) / 16;
      archiveTxCrc = info.header.payloadCrc32;
      archiveTxActive = true;
      archiveNotifySuccessCount = 0;
      archiveNotifyFailureCount = 0;
      Serial.printf("Archive record transfer started: id=%lu tier=%u bytes=%u\n",
        static_cast<unsigned long>(info.header.recordId),
        static_cast<unsigned>(info.header.tier),
        static_cast<unsigned>(info.header.payloadLength));
    } else {
      // No durable or in-RAM backlog remains. Resume the live stream and send
      // the original shared-clock offset again so a reconnected browser can
      // align subsequent PPG sample indices with the IMU timeline.
      if (recordingActive) {
        archiveCapture = false;
        streaming = true;
        nextImuSampleMicros = micros() + IMU_PERIOD_US;
        resetPpgPacket();
        sendPpgStreamSync(ppgStreamOffsetMs, true);
      }
      uint8_t empty[2] = {0xA7, 0x04};
      queueArchiveResponse(empty, sizeof(empty));
      Serial.println("Archive backlog drained; live PPG/IMU stream resumed.");
      updateArchiveStatus();
    }
  }
  archiveControlCharacteristic->setValue("0");
}

static void serviceArchiveTransfer() {
  if (!archiveTxActive || !clientConnected) return;
  const uint32_t nowMs = millis();
  if (static_cast<uint32_t>(nowMs - lastArchiveNotifyMs) < ARCHIVE_NOTIFY_INTERVAL_MS) return;
  lastArchiveNotifyMs = nowMs;
  const OfflineArchive::RecordHeader& h = archiveTxInfo.header;
  uint8_t frame[20] = {0};
  if (archiveTxDataFrame < 3) {
    frame[0] = 0xA7;
    frame[1] = 0x01;
    frame[2] = static_cast<uint8_t>(archiveTxDataFrame);
    frame[3] = 3;
    if (archiveTxDataFrame == 0) {
      writeU32LE(&frame[4], h.recordId);
      writeU32LE(&frame[8], h.sessionId);
      writeU64LE(&frame[12], h.sessionStartedAt);
    } else if (archiveTxDataFrame == 1) {
      frame[4] = h.tier;
      frame[5] = static_cast<uint8_t>(h.ppgCount & 0xFF);
      frame[6] = static_cast<uint8_t>(h.ppgCount >> 8);
      frame[7] = static_cast<uint8_t>(h.imuCount & 0xFF);
      frame[8] = static_cast<uint8_t>(h.imuCount >> 8);
      writeU32LE(&frame[9], h.elapsedStartMs);
      writeU32LE(&frame[13], h.firstPpgIndex);
      frame[17] = static_cast<uint8_t>(h.reserved & 0xFF);
      frame[18] = static_cast<uint8_t>(h.reserved >> 8);
    } else {
      writeU32LE(&frame[4], h.ppgStreamOffsetMs);
      frame[8] = static_cast<uint8_t>(h.payloadLength & 0xFF);
      frame[9] = static_cast<uint8_t>(h.payloadLength >> 8);
      writeU32LE(&frame[10], h.payloadCrc32);
      frame[14] = static_cast<uint8_t>(h.flags & 0xFF);
      frame[15] = h.tier == OfflineArchive::TIER_RAW ? 100 : (h.tier == OfflineArchive::TIER_MEDIUM ? 25 : 0);
    }
    if (!sendArchiveFrame(frame, sizeof(frame))) return; // retry same header part
    archiveTxDataFrame++;
    return;
  }

  const uint16_t payloadFrame = archiveTxDataFrame - 3;
  if (payloadFrame < archiveTxDataFrameCount) {
    frame[0] = 0xA7;
    frame[1] = 0x02;
    frame[2] = static_cast<uint8_t>(payloadFrame & 0xFF);
    frame[3] = static_cast<uint8_t>(payloadFrame >> 8);
    const size_t offset = static_cast<size_t>(payloadFrame) * 16;
    const size_t take = min(static_cast<size_t>(16), static_cast<size_t>(h.payloadLength) - offset);
    memcpy(&frame[4], &offlinePayload[offset], take);
    if (!sendArchiveFrame(frame, sizeof(frame))) return; // retry same payload frame
    archiveTxDataFrame++;
    return;
  }

  uint8_t endFrame[8] = {0xA7, 0x03};
  endFrame[2] = static_cast<uint8_t>(h.payloadLength & 0xFF);
  endFrame[3] = static_cast<uint8_t>(h.payloadLength >> 8);
  writeU32LE(&endFrame[4], archiveTxCrc);
  if (!sendArchiveFrame(endFrame, sizeof(endFrame))) return; // don't release record until END is queued
  archiveTxActive = false;
  Serial.printf("Archive record queued: id=%lu tier=%u bytes=%u frames=%u (notify retries=%lu)\n",
    static_cast<unsigned long>(h.recordId),
    static_cast<unsigned>(h.tier),
    static_cast<unsigned>(h.payloadLength),
    static_cast<unsigned>(archiveTxDataFrameCount + 4),
    static_cast<unsigned long>(archiveNotifyFailureCount));
}


// -------------------- Setup --------------------
void setup() {
  Serial.begin(115200);
  delay(500);
  Serial.println();
  Serial.println("PulseFrame v4.2.2 starting...");

  devicePreferences.begin("pfdevice", false);
  const bool wasCapturing = devicePreferences.getBool("active", false);
  previousSessionInterrupted = wasCapturing;
  deviceSessionId = devicePreferences.getUInt("session", 0);
  sessionStartedAtEpochMs = devicePreferences.getULong64("epoch", 0);
  devicePreferences.putBool("active", false);
  offlineArchive.begin();
  archiveOverflowCount = offlineArchive.overflowCount();
  if (!offlineArchive.available()) archiveWriteFailed = true;

  // Both optical PPG and MPU6050 share this one I2C bus.
  // Their normal 7-bit addresses differ: MAX30102=0x57, MPU6050=0x68.
  Wire.begin(PIN_SDA, PIN_SCL);
  Wire.setClock(100000);

  Serial.println("Initializing MAX30102 at 0x57...");
  if (!ppg.begin(Wire, I2C_SPEED_STANDARD)) {
    Serial.println("ERROR: MAX30102 not detected. Check 3V3, GND, SDA and SCL.");
    while (true) delay(1000);
  }

  ppg.setup(0x1F, 1, 2, PPG_SAMPLE_RATE_HZ, 411, 4096);
  ppg.setPulseAmplitudeRed(0x1F);
  ppg.setPulseAmplitudeIR(0x1F);
  ppg.setPulseAmplitudeGreen(0);
  Serial.println("MAX30102 initialized.");

  Serial.println("Initializing MPU6050 at 0x68...");
  imuAvailable = mpu.begin(0x68, &Wire);
  if (imuAvailable) {
    mpu.setAccelerometerRange(MPU6050_RANGE_4_G);
    mpu.setGyroRange(MPU6050_RANGE_500_DEG);
    mpu.setFilterBandwidth(MPU6050_BAND_10_HZ);
    Serial.println("MPU6050 initialized; IMU output set to 25 Hz.");
  } else {
    Serial.println("WARNING: MPU6050 not detected. PPG-only mode remains available.");
  }

  resetPpgPacket();

  Serial.println("Initializing BLE...");
  NimBLEDevice::init(BLE_DEVICE_NAME);
  bleServer = NimBLEDevice::createServer();
  bleServer->setCallbacks(&serverCallbacks, false);

  NimBLEService* service = bleServer->createService(SERVICE_UUID);

  rawCharacteristic = service->createCharacteristic(
    RAW_UUID,
    NIMBLE_PROPERTY::READ | NIMBLE_PROPERTY::NOTIFY
  );
  rawCharacteristic->setValue("PulseFrame PPG v1");

  controlCharacteristic = service->createCharacteristic(
    CONTROL_UUID,
    NIMBLE_PROPERTY::READ | NIMBLE_PROPERTY::WRITE
  );
  controlCharacteristic->setValue("0");

  imuCharacteristic = service->createCharacteristic(
    IMU_UUID,
    NIMBLE_PROPERTY::READ | NIMBLE_PROPERTY::NOTIFY
  );
  imuCharacteristic->setValue("PulseFrame IMU v1");

  // Read-only hardware status: distinguishes an installed IMU characteristic
  // from an actually detected MPU6050. Kept separate from binary notifications.
  imuStatusCharacteristic = service->createCharacteristic(
    IMU_STATUS_UUID,
    NIMBLE_PROPERTY::READ
  );
  imuStatusCharacteristic->setValue(imuAvailable ? "IMU_READY" : "NO_IMU");

  ppgSyncCharacteristic = service->createCharacteristic(
    PPG_SYNC_UUID,
    NIMBLE_PROPERTY::READ | NIMBLE_PROPERTY::NOTIFY
  );
  ppgSyncCharacteristic->setValue("PPG_SYNC_V1");

  archiveControlCharacteristic = service->createCharacteristic(
    ARCHIVE_CONTROL_UUID, NIMBLE_PROPERTY::READ | NIMBLE_PROPERTY::WRITE
  );
  archiveControlCharacteristic->setValue("0");
  archiveDataCharacteristic = service->createCharacteristic(
    ARCHIVE_DATA_UUID, NIMBLE_PROPERTY::NOTIFY
  );
  archiveDataCharacteristic->setValue("PF_ARCHIVE_V1");
  archiveStatusCharacteristic = service->createCharacteristic(
    ARCHIVE_STATUS_UUID, NIMBLE_PROPERTY::READ
  );
  updateArchiveStatus();

  if (!bleServer->start()) {
    Serial.println("ERROR: BLE GATT server failed to start.");
    while (true) delay(1000);
  }

  NimBLEAdvertising* advertising = NimBLEDevice::getAdvertising();
  advertising->setName(BLE_DEVICE_NAME);
  advertising->addServiceUUID(SERVICE_UUID);
  advertising->enableScanResponse(true);
  advertising->start();

  Serial.println("PulseFrame is advertising over BLE (PPG/IMU + offline archive v1).");
  Serial.println(offlineArchive.available() ? "Offline archive: LittleFS rings ready." : "Offline archive: unavailable; live streaming only.");
  Serial.println(imuAvailable ? "Sensors: MAX30102 + MPU6050" : "Sensors: MAX30102 only");
  Serial.println("Connect from the PulseFrame web dashboard.");
}

// -------------------- Main loop --------------------
void loop() {
  processControlCommand();
  processArchiveControlCommand();

  if (!clientConnected) {
    // Never carry an old control response into a new GATT connection. The
    // browser will re-request unacknowledged records after reconnecting.
    archivePendingResponseLength = 0;
    if (archivePinnedRecordId != 0) {
      offlineArchive.unpinRecord(archivePinnedRecordId);
      archivePinnedRecordId = 0;
      archiveTxActive = false;
    }
  }

  if (recordingActive && !clientConnected) {
    streaming = false;
    archiveCapture = true;
  }

  // Keep the MAX30102 FIFO drained continuously. Offline samples are copied
  // into the current RAM block and committed to LittleFS every ~10 seconds.
  drainPpgFifo(recordingActive);
  serviceImuSchedule();
  servicePendingArchiveResponse();
  serviceArchiveTransfer();
  delay(1);
}
