/*
  PulseFrame BLE MVP
  Board: Seeed XIAO ESP32-C3
  Sensor: MAX30102 using SparkFun MAX3010x Sensor Library
  BLE stack: NimBLE-Arduino 2.x

  BLE service UUID:        9f7a0001-8f2b-4d9a-a3c1-6f5e2a1b0001
  Raw PPG characteristic:  9f7a0002-8f2b-4d9a-a3c1-6f5e2a1b0001 (notify)
  Control characteristic:  9f7a0003-8f2b-4d9a-a3c1-6f5e2a1b0001 (write)

  Control payload:
    0x01 = start streaming
    0x02 = stop streaming

  Raw packet (little-endian; 20 bytes for 2 samples):
    byte 0       : 'P' (0x50)
    byte 1       : protocol version (1)
    byte 2       : sample count (1 or 2)
    byte 3       : reserved (0)
    bytes 4..7   : first sample index (uint32 LE)
    then per sample:
      3 bytes RED (unsigned 18-bit value, little-endian)
      3 bytes IR  (unsigned 18-bit value, little-endian)

  The packet is at most 20 bytes, so it fits the default ATT MTU 23
  notification payload (ATT MTU minus 3 bytes).
*/

#include <Arduino.h>
#include <Wire.h>
#include <string>
#include "MAX30105.h"
#include <NimBLEDevice.h>

// -------------------- Hardware --------------------
static constexpr int PIN_SDA = D4;
static constexpr int PIN_SCL = D5;
static constexpr uint16_t PPG_SAMPLE_RATE_HZ = 100;

MAX30105 ppg;

// -------------------- BLE UUIDs --------------------
static const char* BLE_DEVICE_NAME = "PulseFrame";
static const char* SERVICE_UUID = "9f7a0001-8f2b-4d9a-a3c1-6f5e2a1b0001";
static const char* RAW_UUID     = "9f7a0002-8f2b-4d9a-a3c1-6f5e2a1b0001";
static const char* CONTROL_UUID = "9f7a0003-8f2b-4d9a-a3c1-6f5e2a1b0001";

NimBLEServer* bleServer = nullptr;
NimBLECharacteristic* rawCharacteristic = nullptr;
NimBLECharacteristic* controlCharacteristic = nullptr;

// Callback context only sets flags. Sensor I/O and notifications happen in loop().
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

// -------------------- Packet state --------------------
static uint32_t sampleIndex = 0;
static uint32_t firstIndexInPacket = 0;
static uint8_t samplesInPacket = 0;
static uint8_t packet[20];

static void writeU32LE(uint8_t* dest, uint32_t value) {
  dest[0] = static_cast<uint8_t>(value & 0xFF);
  dest[1] = static_cast<uint8_t>((value >> 8) & 0xFF);
  dest[2] = static_cast<uint8_t>((value >> 16) & 0xFF);
  dest[3] = static_cast<uint8_t>((value >> 24) & 0xFF);
}

static void packU18LE(uint8_t* dest, uint32_t value) {
  value &= 0x3FFFFUL;
  dest[0] = static_cast<uint8_t>(value & 0xFF);
  dest[1] = static_cast<uint8_t>((value >> 8) & 0xFF);
  dest[2] = static_cast<uint8_t>((value >> 16) & 0x03);
}

static void resetPacket() {
  packet[0] = 0x50;  // 'P'
  packet[1] = 0x01;  // protocol version
  packet[2] = 0x00;  // sample count, filled before sending
  packet[3] = 0x00;  // reserved
  samplesInPacket = 0;
}

static void sendPacket() {
  if (samplesInPacket == 0 || rawCharacteristic == nullptr) {
    return;
  }

  packet[2] = samplesInPacket;
  writeU32LE(&packet[4], firstIndexInPacket);
  const size_t packetLength = 8 + (static_cast<size_t>(samplesInPacket) * 6);

  if (clientConnected && streaming) {
    // Send directly from this packet buffer; max length is 20 bytes.
    rawCharacteristic->notify(packet, packetLength);
  }

  resetPacket();
}

static void appendPpgSample(uint32_t red, uint32_t ir) {
  if (!streaming) {
    return;
  }

  if (samplesInPacket == 0) {
    firstIndexInPacket = sampleIndex;
  }

  const size_t offset = 8 + (static_cast<size_t>(samplesInPacket) * 6);
  packU18LE(&packet[offset], red);
  packU18LE(&packet[offset + 3], ir);

  samplesInPacket++;
  sampleIndex++;

  // Two RED/IR pairs = 20-byte notification.
  if (samplesInPacket >= 2) {
    sendPacket();
  }
}

static void drainSensorFifo(bool keepSamples) {
  ppg.check();
  while (ppg.available()) {
    const uint32_t red = ppg.getFIFORed();
    const uint32_t ir = ppg.getFIFOIR();
    if (keepSamples) {
      appendPpgSample(red, ir);
    }
    ppg.nextSample();
  }
}

static void beginStreaming() {
  // Clear old FIFO contents so sample index zero marks this stream's start.
  drainSensorFifo(false);
  sampleIndex = 0;
  resetPacket();
  streaming = true;
  Serial.println("PPG streaming started");
}

static void endStreaming() {
  // Send a final one-sample packet if the stream ended between batches.
  sendPacket();
  streaming = false;
  Serial.printf("PPG streaming stopped at sample %lu\n",
                static_cast<unsigned long>(sampleIndex));
}

// Read one-byte control commands written by the phone.
// 0x01 = start, 0x02 = stop. Reset the value after consuming it.
static void processControlCommand() {
  if (controlCharacteristic == nullptr) return;

  std::string value = controlCharacteristic->getValue();
  if (value.empty()) return;

  const uint8_t command = static_cast<uint8_t>(value[0]);
  if (command != 0x01 && command != 0x02) return;

  if (command == 0x01) {
    if (clientConnected && !streaming) {
      beginStreaming();
    }
  } else if (command == 0x02) {
    if (streaming) {
      endStreaming();
    }
  }

  // Use an unrecognized neutral value so a repeated loop does not
  // execute the same command again.
  controlCharacteristic->setValue("0");
}

// -------------------- Setup --------------------
void setup() {
  Serial.begin(115200);
  delay(500);
  Serial.println();
  Serial.println("PulseFrame BLE MVP starting...");

  Wire.begin(PIN_SDA, PIN_SCL);

  Serial.println("Initializing MAX30102...");
  if (!ppg.begin(Wire, I2C_SPEED_STANDARD)) {
    Serial.println("ERROR: MAX30102 not detected. Check 3V3, GND, SDA and SCL.");
    while (true) {
      delay(1000);
    }
  }

  // Same acquisition settings as the working Phase 1/2 logger.
  ppg.setup(0x1F, 1, 2, PPG_SAMPLE_RATE_HZ, 411, 4096);
  ppg.setPulseAmplitudeRed(0x1F);
  ppg.setPulseAmplitudeIR(0x1F);
  ppg.setPulseAmplitudeGreen(0);

  resetPacket();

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
  
  if (!bleServer->start()) {
    Serial.println("ERROR: BLE GATT server failed to start.");
    while (true) { delay(1000); }
  }

  NimBLEAdvertising* advertising = NimBLEDevice::getAdvertising();
  advertising->setName(BLE_DEVICE_NAME);
  advertising->addServiceUUID(SERVICE_UUID);
  advertising->enableScanResponse(true);
  advertising->start();

  Serial.println("PulseFrame is advertising over BLE.");
  Serial.println("Connect from the PulseFrame web dashboard.");
}

// -------------------- Main loop --------------------
void loop() {
  processControlCommand();

  // Drain the MAX30102 FIFO continuously, even when not streaming,
  // so old samples cannot accumulate between recording sessions.
  drainSensorFifo(streaming && clientConnected);

  // Keep BLE and sensor tasks responsive.
  delay(1);
}
