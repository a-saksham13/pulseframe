/*
  PulseFrame M3.0.3 — PPG + IMU acquisition with explicit PPG stream-time sync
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
  PPG sync protocol v1 (8 bytes): 'T', version=1, 2 reserved bytes,
    first PPG sample elapsed milliseconds since shared stream start (u32 LE).
  This lets the browser align the PPG sample-index timeline with IMU elapsed_ms.
  It is not a precision synchronization scheme for PTT.
*/

#include <Arduino.h>
#include <Wire.h>
#include <math.h>
#include <string>
#include "MAX30105.h"
#include <Adafruit_MPU6050.h>
#include <Adafruit_Sensor.h>
#include <NimBLEDevice.h>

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

NimBLEServer* bleServer = nullptr;
NimBLECharacteristic* rawCharacteristic = nullptr;
NimBLECharacteristic* controlCharacteristic = nullptr;
NimBLECharacteristic* imuCharacteristic = nullptr;
NimBLECharacteristic* imuStatusCharacteristic = nullptr;
NimBLECharacteristic* ppgSyncCharacteristic = nullptr;

volatile bool clientConnected = false;
volatile bool streaming = false;

class PulseFrameServerCallbacks : public NimBLEServerCallbacks {
  void onConnect(NimBLEServer* server, NimBLEConnInfo& connInfo) override {
    clientConnected = true;
    Serial.println("BLE client connected");
  }

  void onDisconnect(NimBLEServer* server, NimBLEConnInfo& connInfo, int reason) override {
    clientConnected = false;
    streaming = false;
    Serial.printf("BLE client disconnected (reason %d); advertising again\n", reason);
    NimBLEDevice::startAdvertising();
  }
};

PulseFrameServerCallbacks serverCallbacks;

// -------------------- Stream clocks and packet state --------------------
static uint32_t ppgSampleIndex = 0;
static uint32_t streamStartMicros = 0;
static uint32_t nextImuSampleMicros = 0;
static uint32_t imuSampleCount = 0;
static bool ppgSyncSent = false;

static uint32_t firstPpgIndexInPacket = 0;
static uint8_t ppgSamplesInPacket = 0;
static uint8_t ppgPacket[20];
static uint8_t imuPacket[20];
static uint8_t ppgSyncPacket[8];

static void writeU32LE(uint8_t* dest, uint32_t value) {
  dest[0] = static_cast<uint8_t>(value & 0xFF);
  dest[1] = static_cast<uint8_t>((value >> 8) & 0xFF);
  dest[2] = static_cast<uint8_t>((value >> 16) & 0xFF);
  dest[3] = static_cast<uint8_t>((value >> 24) & 0xFF);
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

static void sendPpgStreamSync(uint32_t firstSampleElapsedMs) {
  if (!ppgSyncCharacteristic || !clientConnected || !streaming || ppgSyncSent) return;
  ppgSyncPacket[0] = 0x54;  // 'T'
  ppgSyncPacket[1] = 0x01;  // stream-sync protocol v1
  ppgSyncPacket[2] = 0x00;  // reserved
  ppgSyncPacket[3] = 0x00;  // reserved
  writeU32LE(&ppgSyncPacket[4], firstSampleElapsedMs);
  ppgSyncCharacteristic->setValue(ppgSyncPacket, sizeof(ppgSyncPacket));
  ppgSyncCharacteristic->notify(ppgSyncPacket, sizeof(ppgSyncPacket));
  ppgSyncSent = true;
}

static void appendPpgSample(uint32_t red, uint32_t ir) {
  if (!streaming || !clientConnected) return;

  if (ppgSamplesInPacket == 0) {
    firstPpgIndexInPacket = ppgSampleIndex;
  }
  if (ppgSampleIndex == 0 && !ppgSyncSent) {
    // Timestamp the first actual MAX30102 FIFO sample against the same
    // firmware stream clock used by the IMU. The browser adds this offset to
    // PPG's local sample-index timeline before associating motion features.
    const uint32_t firstSampleElapsedMs = (micros() - streamStartMicros) / 1000UL;
    sendPpgStreamSync(firstSampleElapsedMs);
  }

  const size_t offset = 8 + (static_cast<size_t>(ppgSamplesInPacket) * 6);
  packU18LE(&ppgPacket[offset], red);
  packU18LE(&ppgPacket[offset + 3], ir);

  ppgSamplesInPacket++;
  ppgSampleIndex++;

  if (ppgSamplesInPacket >= 2) sendPpgPacket();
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
  if (!imuAvailable || !imuCharacteristic || !clientConnected || !streaming) return;

  sensors_event_t accelEvent, gyroEvent, temperatureEvent;
  if (!mpu.getEvent(&accelEvent, &gyroEvent, &temperatureEvent)) return;

  const uint32_t nowMicros = micros();
  const uint32_t elapsedMs = (nowMicros - streamStartMicros) / 1000UL;

  imuPacket[0] = 0x49;  // 'I'
  imuPacket[1] = 0x01;  // IMU protocol v1
  imuPacket[2] = 0x01;  // bit 0: valid sample
  imuPacket[3] = 0x00;  // reserved
  writeU32LE(&imuPacket[4], elapsedMs);

  writeI16LE(&imuPacket[8],  accelerationToMilliG(accelEvent.acceleration.x));
  writeI16LE(&imuPacket[10], accelerationToMilliG(accelEvent.acceleration.y));
  writeI16LE(&imuPacket[12], accelerationToMilliG(accelEvent.acceleration.z));
  writeI16LE(&imuPacket[14], gyroToDeciDps(gyroEvent.gyro.x));
  writeI16LE(&imuPacket[16], gyroToDeciDps(gyroEvent.gyro.y));
  writeI16LE(&imuPacket[18], gyroToDeciDps(gyroEvent.gyro.z));

  imuCharacteristic->notify(imuPacket, sizeof(imuPacket));
  imuSampleCount++;
}

static void serviceImuSchedule() {
  if (!streaming || !clientConnected || !imuAvailable) return;

  const uint32_t now = micros();
  if (static_cast<int32_t>(now - nextImuSampleMicros) < 0) return;

  // Avoid catch-up bursts if the main loop was delayed.
  if (static_cast<uint32_t>(now - nextImuSampleMicros) > 2UL * IMU_PERIOD_US) {
    nextImuSampleMicros = now + IMU_PERIOD_US;
  } else {
    nextImuSampleMicros += IMU_PERIOD_US;
  }

  sendImuSample();
}

static void beginStreaming() {
  drainPpgFifo(false);
  ppgSampleIndex = 0;
  imuSampleCount = 0;
  ppgSyncSent = false;
  if (ppgSyncCharacteristic) ppgSyncCharacteristic->setValue("PPG_SYNC_V1");
  resetPpgPacket();

  streamStartMicros = micros();
  nextImuSampleMicros = streamStartMicros + IMU_PERIOD_US;
  streaming = true;

  Serial.println("PPG + IMU streaming started");
}

static void endStreaming() {
  // Drain samples already present in the MAX30102 FIFO before closing the
  // stream. This prevents an avoidable short tail loss when STOP is received.
  drainPpgFifo(true);
  sendPpgPacket();
  streaming = false;
  Serial.printf("Streaming stopped: %lu PPG samples, %lu IMU samples\n",
                static_cast<unsigned long>(ppgSampleIndex),
                static_cast<unsigned long>(imuSampleCount));
}

static void processControlCommand() {
  if (!controlCharacteristic) return;

  std::string value = controlCharacteristic->getValue();
  if (value.empty()) return;

  const uint8_t command = static_cast<uint8_t>(value[0]);
  if (command == 0x01 && clientConnected && !streaming) {
    beginStreaming();
  } else if (command == 0x02 && streaming) {
    endStreaming();
  }

  controlCharacteristic->setValue("0");
}

// -------------------- Setup --------------------
void setup() {
  Serial.begin(115200);
  delay(500);
  Serial.println();
  Serial.println("PulseFrame M3.0.3 starting...");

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

  if (!bleServer->start()) {
    Serial.println("ERROR: BLE GATT server failed to start.");
    while (true) delay(1000);
  }

  NimBLEAdvertising* advertising = NimBLEDevice::getAdvertising();
  advertising->setName(BLE_DEVICE_NAME);
  advertising->addServiceUUID(SERVICE_UUID);
  advertising->enableScanResponse(true);
  advertising->start();

  Serial.println("PulseFrame is advertising over BLE (PPG sync v1 enabled).");
  Serial.println(imuAvailable ? "Sensors: MAX30102 + MPU6050" : "Sensors: MAX30102 only");
  Serial.println("Connect from the PulseFrame web dashboard.");
}

// -------------------- Main loop --------------------
void loop() {
  processControlCommand();

  // Keep the MAX30102 FIFO drained continuously to prevent overflow.
  drainPpgFifo(streaming && clientConnected);

  // Read and notify one IMU sample every 40 ms (25 Hz).
  serviceImuSchedule();

  delay(1);
}
