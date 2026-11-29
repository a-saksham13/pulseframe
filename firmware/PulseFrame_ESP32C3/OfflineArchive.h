#pragma once

#include <Arduino.h>
#include <LittleFS.h>
#include <Preferences.h>
#include <math.h>
#include <stdint.h>
#include <string.h>

/*
 * Bounded, progressively compacted PulseFrame offline archive.
 *
 * The custom 2.125 MiB LittleFS partition is preallocated as fixed-size rings:
 *   RAW:     30 x 10,240 B  ~= 5 min at 100 Hz PPG / 25 Hz IMU
 *   MEDIUM: 180 x  2,048 B  ~= 30 min at 25 Hz PPG / 5 Hz IMU
 *   MINUTE: 2,500 x 128 B  ~= 41.7 h of one-minute summaries
 *   HOUR:   1,500 x 128 B  ~= 62.5 d of hourly summaries
 *   DAY:    5,000 x 128 B  ~= 13.7 y at one bucket-producing session/day
 *
 * Data is compacted only when the next tier needs a free slot. A target record
 * is committed (payload + CRC, then valid header) before its source records are
 * invalidated. Power loss can therefore leave duplicate representations, but
 * cannot delete the source before its replacement has been committed.
 *
 * Summary tiers retain optical-signal statistics and IMU motion intensity only.
 * They do not claim to preserve recoverable heart-rate, SpO2 or respiratory-rate
 * estimates. Those require waveform windows and must be calculated on the phone.
 */
class OfflineArchive {
public:
  static constexpr uint8_t TIER_RAW = 1;
  static constexpr uint8_t TIER_MEDIUM = 2;
  static constexpr uint8_t TIER_MINUTE = 3;
  static constexpr uint8_t TIER_HOUR = 4;
  static constexpr uint8_t TIER_DAY = 5;

  static constexpr uint32_t MAGIC = 0x50465231UL; // "PFR1"
  static constexpr size_t HEADER_BYTES = 48;
  static constexpr size_t RAW_SLOT_BYTES = 10240;
  static constexpr size_t MEDIUM_SLOT_BYTES = 2048;
  static constexpr size_t SUMMARY_SLOT_BYTES = 128;
  static constexpr size_t DAY_STAGE_SLOT_BYTES = 128;
  static constexpr uint16_t RAW_SLOTS = 30;
  static constexpr uint16_t MEDIUM_SLOTS = 180;
  static constexpr uint16_t MINUTE_SLOTS = 2500;
  static constexpr uint16_t HOUR_SLOTS = 1500;
  static constexpr uint16_t DAY_SLOTS = 5000;
  static constexpr size_t MAX_PAYLOAD_BYTES = 10000;
  static constexpr uint16_t FLAG_RETIRED = 0x8000;

#pragma pack(push, 1)
  struct RecordHeader {
    uint32_t magic;
    uint8_t version;
    uint8_t tier;
    uint16_t flags;
    uint32_t recordId;
    uint32_t sessionId;
    uint64_t sessionStartedAt;
    uint32_t elapsedStartMs;
    uint32_t firstPpgIndex;
    uint32_t ppgStreamOffsetMs;
    uint16_t payloadLength;
    uint16_t ppgCount;
    uint16_t imuCount;
    uint16_t reserved;
    uint32_t payloadCrc32;
  };
#pragma pack(pop)
  static_assert(sizeof(RecordHeader) == HEADER_BYTES, "Offline archive header layout must remain 48 bytes");

  struct RecordInfo {
    RecordHeader header;
    uint16_t slot;
  };

  bool begin() {
    _prefs.begin("pfarchive", false);
    const bool firstFormat = !_prefs.getBool("fsinit", false);
    if (!LittleFS.begin(firstFormat, "/littlefs", 10, "spiffs")) {
      Serial.println("ERROR: LittleFS archive partition could not be mounted; offline capture disabled.");
      _available = false;
      return false;
    }
    // Only mark the filesystem initialized after every fixed-size ring file is
    // complete. If power fails during first-time preallocation, the next boot
    // may repair the incomplete files because no archive was yet available.
    const bool filesReady =
      ensureFile("/pf_raw.bin", RAW_SLOTS, RAW_SLOT_BYTES, firstFormat) &&
      ensureFile("/pf_medium.bin", MEDIUM_SLOTS, MEDIUM_SLOT_BYTES, firstFormat) &&
      ensureFile("/pf_minute.bin", MINUTE_SLOTS, SUMMARY_SLOT_BYTES, firstFormat) &&
      ensureFile("/pf_hour.bin", HOUR_SLOTS, SUMMARY_SLOT_BYTES, firstFormat) &&
      ensureFile("/pf_day.bin", DAY_SLOTS, SUMMARY_SLOT_BYTES, firstFormat) &&
      ensureFile("/pf_day_stage.bin", 1, DAY_STAGE_SLOT_BYTES, firstFormat);
    const bool stageRecovered = filesReady && recoverStagedDayRecord();
    _available = filesReady && stageRecovered;
    if (_available) {
      _prefs.putBool("fsinit", true);
    } else {
      Serial.println("ERROR: Offline archive ring files or staged recovery could not be initialized; capture-to-flash is disabled.");
    }
    return _available;
  }

  bool available() const { return _available; }

  uint32_t nextSessionId() {
    uint32_t value = _prefs.getUInt("session", 0) + 1;
    if (value == 0) value = 1;
    _prefs.putUInt("session", value);
    return value;
  }

  uint32_t overflowCount() { return _prefs.getUInt("overflow", 0); }

  bool storeRaw(uint32_t sessionId, uint64_t sessionStartedAt, uint32_t elapsedStartMs,
                uint32_t firstPpgIndex, uint32_t ppgStreamOffsetMs,
                uint16_t ppgCount, uint16_t imuCount,
                const uint8_t* payload, uint16_t payloadLength) {
    // One 10-second block at the nominal 25 Hz IMU rate contains at most 250
    // rows, which fit in the archive BEGIN flags byte.
    if (imuCount > 250 || ppgCount > 1000 || payloadLength > MAX_PAYLOAD_BYTES) return false;
    RecordHeader header{};
    header.version = 1;
    header.tier = TIER_RAW;
    header.sessionId = sessionId;
    header.sessionStartedAt = sessionStartedAt;
    header.elapsedStartMs = elapsedStartMs;
    header.firstPpgIndex = firstPpgIndex;
    header.ppgStreamOffsetMs = ppgStreamOffsetMs;
    header.ppgCount = ppgCount;
    header.reserved = ppgCount; // Exact original 100 Hz sample count represented by this block.
    // The low flag byte carries the original 25 Hz IMU count through the
    // medium tier. The high bit remains reserved for FLAG_RETIRED.
    header.flags = imuCount;
    header.imuCount = imuCount;
    header.payloadLength = payloadLength;
    header.payloadCrc32 = crc32(payload, payloadLength);
    return writeRecord(header, payload);
  }

  bool loadOldest(RecordInfo& info, uint8_t* payload, size_t payloadCapacity) {
    if (!_available) return false;
    // Skip and account for a corrupt oldest block instead of reporting an
    // empty archive and leaving the same unreadable slot at the head forever.
    for (uint32_t attempt = 0; attempt < 12000; attempt++) {
      RecordHeader header{};
      int tier = 0;
      uint16_t slot = 0;
      if (!findOldest(header, tier, slot)) return false;
      if (header.payloadLength > payloadCapacity ||
          header.payloadLength > slotBytes(static_cast<uint8_t>(tier)) - HEADER_BYTES ||
          !readPayload(static_cast<uint8_t>(tier), slot, header, payload, payloadCapacity)) {
        invalidateSlot(static_cast<uint8_t>(tier), slot);
        incrementOverflow();
        continue;
      }
      info.header = header;
      info.slot = slot;
      return true;
    }
    return false;
  }

  void pinRecord(uint32_t recordId) { _pinnedRecordId = recordId; }
  void unpinRecord(uint32_t recordId) { if (_pinnedRecordId == recordId) _pinnedRecordId = 0; }

  bool acknowledge(uint32_t recordId) {
    if (!_available) return false;
    // Source tiers are checked before their compacted replacements. If a reset
    // happened after a replacement was committed but before all source slots
    // were cleared, an ACK for the original record can remove the source copy.
    const uint8_t tiers[] = { TIER_RAW, TIER_MEDIUM, TIER_MINUTE, TIER_HOUR, TIER_DAY };
    for (uint8_t tier : tiers) {
      File file = LittleFS.open(pathFor(tier), FILE_READ);
      if (!file) continue;
      for (uint16_t slot = 0; slot < slotCount(tier); slot++) {
        RecordHeader header{};
        if (readHeaderAt(file, tier, slot, header) && isLiveHeader(header) && header.recordId == recordId) {
          file.close();
          const bool ok = invalidateSlot(tier, slot);
          if (ok) unpinRecord(recordId);
          return ok;
        }
      }
      file.close();
    }
    return false;
  }

  uint32_t pendingRecordCount() {
    if (!_available) return 0;
    uint32_t count = 0;
    const uint8_t tiers[] = { TIER_RAW, TIER_MEDIUM, TIER_MINUTE, TIER_HOUR, TIER_DAY };
    for (uint8_t tier : tiers) {
      File file = LittleFS.open(pathFor(tier), FILE_READ);
      if (!file) continue;
      for (uint16_t slot = 0; slot < slotCount(tier); slot++) {
        RecordHeader header{};
        if (readHeaderAt(file, tier, slot, header) && isLiveHeader(header)) count++;
      }
      file.close();
    }
    return count;
  }

private:
  Preferences _prefs;
  bool _available = false;
  uint32_t _nextRecordIdValue = 0;
  uint32_t _recordIdReservedThrough = 0;
  uint32_t _pinnedRecordId = 0;
  static constexpr uint32_t RECORD_ID_RESERVATION_SIZE = 128;

  // Compaction buffers live in the static OfflineArchive object rather than
  // on the Arduino loop-task stack (the raw tier payload is 10 kB).
  uint8_t _rawScratch[MAX_PAYLOAD_BYTES]{};
  uint8_t _mediumScratch[MEDIUM_SLOT_BYTES - HEADER_BYTES]{};
  uint16_t _mediumSlotScratch[MEDIUM_SLOTS]{};
  uint16_t _minuteSlotScratch[MINUTE_SLOTS]{};
  uint16_t _hourSlotScratch[HOUR_SLOTS]{};
  uint16_t _hourRetireScratch[HOUR_SLOTS]{};

  static const char* pathFor(uint8_t tier) {
    switch (tier) {
      case TIER_RAW: return "/pf_raw.bin";
      case TIER_MEDIUM: return "/pf_medium.bin";
      case TIER_MINUTE: return "/pf_minute.bin";
      case TIER_HOUR: return "/pf_hour.bin";
      default: return "/pf_day.bin";
    }
  }

  static uint16_t slotCount(uint8_t tier) {
    switch (tier) {
      case TIER_RAW: return RAW_SLOTS;
      case TIER_MEDIUM: return MEDIUM_SLOTS;
      case TIER_MINUTE: return MINUTE_SLOTS;
      case TIER_HOUR: return HOUR_SLOTS;
      default: return DAY_SLOTS;
    }
  }

  static size_t slotBytes(uint8_t tier) {
    return (tier == TIER_RAW) ? RAW_SLOT_BYTES :
      (tier == TIER_MEDIUM) ? MEDIUM_SLOT_BYTES : SUMMARY_SLOT_BYTES;
  }

  static bool isLiveHeader(const RecordHeader& header) {
    return header.magic == MAGIC && header.version == 1 && !(header.flags & FLAG_RETIRED);
  }

  static uint32_t crc32(const uint8_t* data, size_t length) {
    uint32_t crc = 0xFFFFFFFFUL;
    for (size_t i = 0; i < length; i++) {
      crc ^= data[i];
      for (uint8_t bit = 0; bit < 8; bit++) crc = (crc >> 1) ^ ((crc & 1) ? 0xEDB88320UL : 0UL);
    }
    return crc ^ 0xFFFFFFFFUL;
  }

  static void writeU16(uint8_t* out, uint16_t value) {
    out[0] = static_cast<uint8_t>(value & 0xFF);
    out[1] = static_cast<uint8_t>(value >> 8);
  }

  static void writeU32(uint8_t* out, uint32_t value) {
    for (uint8_t i = 0; i < 4; i++) out[i] = static_cast<uint8_t>(value >> (8 * i));
  }

  static uint16_t readU16(const uint8_t* in) {
    return static_cast<uint16_t>(in[0] | (static_cast<uint16_t>(in[1]) << 8));
  }

  static uint32_t readU32(const uint8_t* in) {
    return static_cast<uint32_t>(in[0]) | (static_cast<uint32_t>(in[1]) << 8) |
      (static_cast<uint32_t>(in[2]) << 16) | (static_cast<uint32_t>(in[3]) << 24);
  }

  static int16_t readI16(const uint8_t* in) { return static_cast<int16_t>(readU16(in)); }

  void incrementOverflow() { _prefs.putUInt("overflow", overflowCount() + 1); }

  bool ensureFile(const char* path, uint16_t slots, size_t bytesPerSlot, bool allowFirstInitRepair) {
    const size_t expected = static_cast<size_t>(slots) * bytesPerSlot;
    if (LittleFS.exists(path)) {
      File existing = LittleFS.open(path, FILE_READ);
      const size_t size = existing ? existing.size() : 0;
      if (existing) existing.close();
      if (size == expected) return true;
      if (!allowFirstInitRepair || !LittleFS.remove(path)) return false;
    }
    File file = LittleFS.open(path, FILE_WRITE);
    if (!file) return false;
    uint8_t blank[512];
    memset(blank, 0xFF, sizeof(blank));
    size_t written = 0;
    while (written < expected) {
      const size_t take = (sizeof(blank) < (expected - written)) ? sizeof(blank) : (expected - written);
      if (file.write(blank, take) != take) { file.close(); return false; }
      written += take;
    }
    file.flush();
    const bool ok = file.size() == expected;
    file.close();
    return ok;
  }

  bool readHeaderAt(File& file, uint8_t tier, uint16_t slot, RecordHeader& header) {
    const size_t offset = static_cast<size_t>(slot) * slotBytes(tier);
    return file.seek(offset) && file.read(reinterpret_cast<uint8_t*>(&header), sizeof(header)) == sizeof(header);
  }

  bool readPayload(uint8_t tier, uint16_t slot, const RecordHeader& header, uint8_t* payload, size_t capacity) {
    if (header.payloadLength > capacity || header.payloadLength > slotBytes(tier) - HEADER_BYTES) return false;
    File file = LittleFS.open(pathFor(tier), FILE_READ);
    if (!file) return false;
    const size_t offset = static_cast<size_t>(slot) * slotBytes(tier) + HEADER_BYTES;
    const bool readOk = file.seek(offset) && file.read(payload, header.payloadLength) == header.payloadLength;
    file.close();
    return readOk && crc32(payload, header.payloadLength) == header.payloadCrc32;
  }

  bool invalidateSlot(uint8_t tier, uint16_t slot) {
    File file = LittleFS.open(pathFor(tier), "r+");
    if (!file) return false;
    const size_t offset = static_cast<size_t>(slot) * slotBytes(tier);
    const uint32_t invalid = 0;
    const bool ok = file.seek(offset) && file.write(reinterpret_cast<const uint8_t*>(&invalid), sizeof(invalid)) == sizeof(invalid);
    file.flush();
    file.close();
    return ok;
  }

  int findFreeSlot(uint8_t tier) {
    File file = LittleFS.open(pathFor(tier), FILE_READ);
    if (!file) return -1;
    int result = -1;
    for (uint16_t slot = 0; slot < slotCount(tier); slot++) {
      RecordHeader header{};
      if (!readHeaderAt(file, tier, slot, header) || !isLiveHeader(header)) { result = slot; break; }
    }
    file.close();
    return result;
  }

  bool findOldestInTier(uint8_t tier, RecordHeader& oldest, uint16_t& oldestSlot, bool skipPinned = false) {
    File file = LittleFS.open(pathFor(tier), FILE_READ);
    if (!file) return false;
    bool found = false;
    uint64_t bestTime = UINT64_MAX;
    for (uint16_t slot = 0; slot < slotCount(tier); slot++) {
      RecordHeader header{};
      if (!readHeaderAt(file, tier, slot, header) || !isLiveHeader(header)) continue;
      if (skipPinned && _pinnedRecordId != 0 && header.recordId == _pinnedRecordId) continue;
      const uint64_t absolute = header.sessionStartedAt + header.elapsedStartMs;
      if (!found || absolute < bestTime) {
        found = true;
        bestTime = absolute;
        oldest = header;
        oldestSlot = slot;
      }
    }
    file.close();
    return found;
  }

  bool findOldest(RecordHeader& oldest, int& tierOut, uint16_t& slotOut) {
    bool found = false;
    uint64_t bestTime = UINT64_MAX;
    const uint8_t tiers[] = { TIER_RAW, TIER_MEDIUM, TIER_MINUTE, TIER_HOUR, TIER_DAY };
    for (uint8_t tier : tiers) {
      RecordHeader candidate{};
      uint16_t slot = 0;
      if (!findOldestInTier(tier, candidate, slot)) continue;
      const uint64_t absolute = candidate.sessionStartedAt + candidate.elapsedStartMs;
      if (!found || absolute < bestTime) {
        found = true;
        bestTime = absolute;
        oldest = candidate;
        tierOut = tier;
        slotOut = slot;
      }
    }
    return found;
  }

  bool writeRecord(RecordHeader header, const uint8_t* payload) {
    if (!_available || header.payloadLength > MAX_PAYLOAD_BYTES) return false;
    if (!makeSpaceFor(header.tier)) return false;
    const int slot = findFreeSlot(header.tier);
    if (slot < 0) return false;
    header.recordId = nextRecordId();
    return writeToSlot(header.tier, static_cast<uint16_t>(slot), header, payload);
  }

  uint32_t nextRecordId() {
    if (_nextRecordIdValue == 0 || _nextRecordIdValue > _recordIdReservedThrough) {
      uint32_t lastReserved = _prefs.getUInt("reclimit", 0);
      // Exhaustion is practically unreachable; wrap to a fresh non-zero range.
      if (lastReserved > UINT32_MAX - RECORD_ID_RESERVATION_SIZE) lastReserved = 0;
      _nextRecordIdValue = lastReserved + 1;
      _recordIdReservedThrough = lastReserved + RECORD_ID_RESERVATION_SIZE;
      // Persist a high-water mark once per 128 IDs. IDs skipped after a reboot
      // are harmless; reuse of an already issued ID is not.
      _prefs.putUInt("reclimit", _recordIdReservedThrough);
    }
    return _nextRecordIdValue++;
  }

  bool writeToSlot(uint8_t tier, uint16_t slot, RecordHeader header, const uint8_t* payload) {
    if (header.payloadLength > slotBytes(tier) - HEADER_BYTES) return false;
    File file = LittleFS.open(pathFor(tier), "r+");
    if (!file) return false;
    const size_t offset = static_cast<size_t>(slot) * slotBytes(tier);
    header.magic = 0;
    header.version = 1;
    bool ok = file.seek(offset) && file.write(reinterpret_cast<const uint8_t*>(&header), sizeof(header)) == sizeof(header);
    file.flush();
    if (ok && header.payloadLength) {
      ok = file.seek(offset + HEADER_BYTES) && file.write(payload, header.payloadLength) == header.payloadLength;
      file.flush();
    }
    if (ok) {
      header.magic = MAGIC;
      ok = file.seek(offset) && file.write(reinterpret_cast<const uint8_t*>(&header), sizeof(header)) == sizeof(header);
      file.flush();
    }
    file.close();
    return ok;
  }

  bool makeSpaceFor(uint8_t tier) {
    if (findFreeSlot(tier) >= 0) return true;
    switch (tier) {
      case TIER_RAW: return compactOldestRawToMedium();
      case TIER_MEDIUM: return compactOldestMediumToMinute();
      case TIER_MINUTE: return compactOldestSummaryToCoarser(TIER_MINUTE, TIER_HOUR, 60UL * 60UL * 1000UL, 60);
      case TIER_HOUR: return compactOldestSummaryToCoarser(TIER_HOUR, TIER_DAY, 24UL * 60UL * 60UL * 1000UL, 24);
      case TIER_DAY:
        // Daily-tier replacement is handled by writeDaySummary().
        return false;
      default: return false;
    }
  }

  bool compactOldestRawToMedium() {
    RecordHeader rawHeader{};
    uint16_t rawSlot = 0;
    if (!findOldestInTier(TIER_RAW, rawHeader, rawSlot, true)) return false;
    if (!makeSpaceFor(TIER_MEDIUM)) return false;
    if (!readPayload(TIER_RAW, rawSlot, rawHeader, _rawScratch, sizeof(_rawScratch))) {
      if (invalidateSlot(TIER_RAW, rawSlot)) incrementOverflow();
      return true;
    }

    const size_t rawPpgBytes = static_cast<size_t>(rawHeader.ppgCount) * 6;
    const size_t rawImuBytes = static_cast<size_t>(rawHeader.imuCount) * 16;
    if (rawPpgBytes + rawImuBytes != rawHeader.payloadLength) {
      if (invalidateSlot(TIER_RAW, rawSlot)) incrementOverflow();
      return true;
    }

    size_t out = 0;
    uint16_t mediumPpgCount = 0;
    for (uint16_t i = 0; i < rawHeader.ppgCount; i += 4) {
      uint32_t redSum = 0;
      uint32_t irSum = 0;
      uint8_t groupCount = 0;
      for (uint8_t j = 0; j < 4 && (i + j) < rawHeader.ppgCount; j++) {
        const size_t at = static_cast<size_t>(i + j) * 6;
        const uint32_t red = static_cast<uint32_t>(_rawScratch[at]) |
          (static_cast<uint32_t>(_rawScratch[at + 1]) << 8) |
          ((static_cast<uint32_t>(_rawScratch[at + 2]) & 0x03) << 16);
        const uint32_t ir = static_cast<uint32_t>(_rawScratch[at + 3]) |
          (static_cast<uint32_t>(_rawScratch[at + 4]) << 8) |
          ((static_cast<uint32_t>(_rawScratch[at + 5]) & 0x03) << 16);
        redSum += red;
        irSum += ir;
        groupCount++;
      }
      if (!groupCount || out + 4 > sizeof(_mediumScratch)) return false;
      writeU16(&_mediumScratch[out], static_cast<uint16_t>((redSum / groupCount) >> 2));
      writeU16(&_mediumScratch[out + 2], static_cast<uint16_t>((irSum / groupCount) >> 2));
      out += 4;
      mediumPpgCount++;
    }

    const size_t imuStart = rawPpgBytes;
    uint16_t mediumImuCount = 0;
    for (uint16_t i = 0; i < rawHeader.imuCount; i += 5) {
      const size_t at = imuStart + static_cast<size_t>(i) * 16;
      if (out + 16 > sizeof(_mediumScratch)) return false;
      memcpy(&_mediumScratch[out], &_rawScratch[at], 16);
      out += 16;
      mediumImuCount++;
    }

    RecordHeader medium = rawHeader;
    medium.tier = TIER_MEDIUM;
    medium.recordId = 0;
    medium.ppgCount = mediumPpgCount;
    medium.reserved = rawHeader.reserved ? rawHeader.reserved : rawHeader.ppgCount;
    medium.flags = rawHeader.flags; // Preserve exact original 25 Hz IMU coverage.
    medium.imuCount = mediumImuCount;
    medium.payloadLength = static_cast<uint16_t>(out);
    medium.payloadCrc32 = crc32(_mediumScratch, out);
    const int freeSlot = findFreeSlot(TIER_MEDIUM);
    if (freeSlot < 0 || !writeToSlot(TIER_MEDIUM, static_cast<uint16_t>(freeSlot), withNewRecordId(medium), _mediumScratch)) return false;

    // The medium copy is committed before the full-resolution source is freed.
    if (!invalidateSlot(TIER_RAW, rawSlot)) {
      // If invalidation fails, the valid target remains and both representations
      // may be replayed after reboot; IndexedDB block-key deduplication handles
      // packet retries, while interval-level import deduplication handles this
      // rare compaction-recovery duplicate.
      Serial.println("WARNING: Compacted raw slot could not be invalidated; duplicate interval may be replayed.");
    }
    return true;
  }

  RecordHeader withNewRecordId(RecordHeader header) {
    header.recordId = nextRecordId();
    return header;
  }

  bool compactOldestMediumToMinute() {
    RecordHeader oldest{};
    uint16_t oldestSlot = 0;
    if (!findOldestInTier(TIER_MEDIUM, oldest, oldestSlot, true)) return false;

    const uint32_t minute = oldest.elapsedStartMs / 60000UL;
    double redSum = 0.0, redSq = 0.0, irSum = 0.0, irSq = 0.0;
    uint32_t redMin = UINT32_MAX, redMax = 0, irMin = UINT32_MAX, irMax = 0;
    uint32_t ppgCount = 0, originalPpgCount = 0;
    uint32_t originalImuCount = 0, elapsedEndMs = oldest.elapsedStartMs;
    double accelSq = 0.0, gyroSq = 0.0;
    uint32_t accelCount = 0, gyroCount = 0;
    uint16_t grouped = 0;

    File mediumFile = LittleFS.open(pathFor(TIER_MEDIUM), FILE_READ);
    if (!mediumFile) return false;
    for (uint16_t slot = 0; slot < MEDIUM_SLOTS; slot++) {
      RecordHeader header{};
      if (!readHeaderAt(mediumFile, TIER_MEDIUM, slot, header) || !isLiveHeader(header) ||
          header.sessionId != oldest.sessionId || header.elapsedStartMs / 60000UL != minute ||
          (_pinnedRecordId != 0 && header.recordId == _pinnedRecordId)) continue;
      if (!readPayload(TIER_MEDIUM, slot, header, _mediumScratch, sizeof(_mediumScratch))) continue;
      const size_t ppgBytes = static_cast<size_t>(header.ppgCount) * 4;
      const size_t imuBytes = static_cast<size_t>(header.imuCount) * 16;
      if (ppgBytes + imuBytes != header.payloadLength) continue;

      for (uint16_t i = 0; i < header.ppgCount; i++) {
        const uint32_t red = readU16(&_mediumScratch[static_cast<size_t>(i) * 4]);
        const uint32_t ir = readU16(&_mediumScratch[static_cast<size_t>(i) * 4 + 2]);
        redSum += red; redSq += static_cast<double>(red) * red;
        irSum += ir; irSq += static_cast<double>(ir) * ir;
        if (red < redMin) redMin = red;
        if (red > redMax) redMax = red;
        if (ir < irMin) irMin = ir;
        if (ir > irMax) irMax = ir;
      }

      const size_t imuStart = ppgBytes;
      for (uint16_t i = 0; i < header.imuCount; i++) {
        const size_t at = imuStart + static_cast<size_t>(i) * 16;
        const double ax = readI16(&_mediumScratch[at + 4]);
        const double ay = readI16(&_mediumScratch[at + 6]);
        const double az = readI16(&_mediumScratch[at + 8]);
        const double gx = readI16(&_mediumScratch[at + 10]);
        const double gy = readI16(&_mediumScratch[at + 12]);
        const double gz = readI16(&_mediumScratch[at + 14]);
        const double dynamicMg = sqrt(ax * ax + ay * ay + az * az) - 1000.0;
        accelSq += dynamicMg * dynamicMg;
        gyroSq += gx * gx + gy * gy + gz * gz;
        accelCount++;
        gyroCount++;
      }
      ppgCount += header.ppgCount;
      originalPpgCount += header.reserved ? header.reserved : static_cast<uint32_t>(header.ppgCount) * 4UL;
      const uint32_t representedImu = (header.flags & 0x7FFFU)
        ? static_cast<uint32_t>(header.flags & 0x7FFFU)
        : static_cast<uint32_t>(header.imuCount) * 5UL;
      originalImuCount += representedImu;
      const uint32_t originalSamples = header.reserved ? header.reserved : static_cast<uint32_t>(header.ppgCount) * 4UL;
      const uint32_t candidateEnd = header.elapsedStartMs + originalSamples * 10UL;
      if (candidateEnd > elapsedEndMs) elapsedEndMs = candidateEnd;
      if (grouped < MEDIUM_SLOTS) _mediumSlotScratch[grouped++] = slot;
    }
    mediumFile.close();
    if (grouped == 0) return false;
    if (!makeSpaceFor(TIER_MINUTE)) return false;

    uint8_t summaryPayload[56] = {0};
    writeU32(&summaryPayload[0], elapsedEndMs);
    writeU32(&summaryPayload[4], ppgCount);
    // Summary IMU count is the original 25 Hz coverage, while RMS values
    // below are computed from the retained ~5 Hz samples.
    writeU32(&summaryPayload[8], originalImuCount);
    const uint32_t redMean = ppgCount ? static_cast<uint32_t>(redSum / ppgCount) : 0;
    const uint32_t irMean = ppgCount ? static_cast<uint32_t>(irSum / ppgCount) : 0;
    const double redVariance = ppgCount ? (redSq / ppgCount) - (static_cast<double>(redMean) * redMean) : 0.0;
    const double irVariance = ppgCount ? (irSq / ppgCount) - (static_cast<double>(irMean) * irMean) : 0.0;
    const uint32_t redStd = ppgCount ? static_cast<uint32_t>(sqrt(redVariance > 0.0 ? redVariance : 0.0)) : 0;
    const uint32_t irStd = ppgCount ? static_cast<uint32_t>(sqrt(irVariance > 0.0 ? irVariance : 0.0)) : 0;
    writeU32(&summaryPayload[12], redMean); writeU32(&summaryPayload[16], redStd);
    writeU32(&summaryPayload[20], ppgCount ? redMin : 0); writeU32(&summaryPayload[24], ppgCount ? redMax : 0);
    writeU32(&summaryPayload[28], irMean); writeU32(&summaryPayload[32], irStd);
    writeU32(&summaryPayload[36], ppgCount ? irMin : 0); writeU32(&summaryPayload[40], ppgCount ? irMax : 0);
    const uint16_t accelRms = accelCount ? static_cast<uint16_t>(sqrt(accelSq / accelCount)) : 0;
    const uint16_t gyroRmsX10 = gyroCount ? static_cast<uint16_t>(sqrt(gyroSq / gyroCount)) : 0;
    writeU16(&summaryPayload[44], accelRms);
    writeU16(&summaryPayload[46], gyroRmsX10);
    const uint32_t flags = (grouped < 6 ? 0x01UL : 0UL) | (originalImuCount == 0 ? 0x02UL : 0UL);
    writeU32(&summaryPayload[48], flags);
    writeU32(&summaryPayload[52], originalPpgCount);

    RecordHeader summary = oldest;
    summary.tier = TIER_MINUTE;
    summary.ppgCount = (ppgCount > 65535UL) ? 65535 : static_cast<uint16_t>(ppgCount);
    summary.reserved = (originalPpgCount > 65535UL) ? 65535 : static_cast<uint16_t>(originalPpgCount);
    summary.imuCount = (originalImuCount > 65535UL) ? 65535 : static_cast<uint16_t>(originalImuCount);
    summary.flags = 0; // Summary records do not use the waveform-tier IMU-count flag byte.
    summary.elapsedStartMs = minute * 60000UL;
    summary.payloadLength = sizeof(summaryPayload);
    summary.payloadCrc32 = crc32(summaryPayload, sizeof(summaryPayload));
    const int freeSlot = findFreeSlot(TIER_MINUTE);
    if (freeSlot < 0 || !writeToSlot(TIER_MINUTE, static_cast<uint16_t>(freeSlot), withNewRecordId(summary), summaryPayload)) return false;

    for (uint16_t i = 0; i < grouped; i++) {
      if (!invalidateSlot(TIER_MEDIUM, _mediumSlotScratch[i])) {
        Serial.println("WARNING: Minute summary committed but one medium source slot could not be invalidated.");
      }
    }
    return true;
  }

  bool clearDayStage() {
    File file = LittleFS.open("/pf_day_stage.bin", "r+");
    if (!file) return false;
    const uint32_t invalid = 0;
    const bool ok = file.seek(0) && file.write(reinterpret_cast<const uint8_t*>(&invalid), sizeof(invalid)) == sizeof(invalid);
    file.flush();
    file.close();
    return ok;
  }

  bool writeDayStage(const RecordHeader& sourceHeader, const uint8_t* payload) {
    File file = LittleFS.open("/pf_day_stage.bin", "r+");
    if (!file) return false;
    RecordHeader header = sourceHeader;
    header.magic = 0;
    bool ok = file.seek(0) && file.write(reinterpret_cast<const uint8_t*>(&header), sizeof(header)) == sizeof(header);
    file.flush();
    if (ok && header.payloadLength) {
      ok = file.seek(HEADER_BYTES) && file.write(payload, header.payloadLength) == header.payloadLength;
      file.flush();
    }
    if (ok) {
      header.magic = MAGIC;
      ok = file.seek(0) && file.write(reinterpret_cast<const uint8_t*>(&header), sizeof(header)) == sizeof(header);
      file.flush();
    }
    file.close();
    return ok;
  }

  bool dayRecordExists(uint32_t recordId) {
    File file = LittleFS.open(pathFor(TIER_DAY), FILE_READ);
    if (!file) return false;
    bool found = false;
    for (uint16_t slot = 0; slot < DAY_SLOTS; slot++) {
      RecordHeader header{};
      if (readHeaderAt(file, TIER_DAY, slot, header) && isLiveHeader(header) && header.recordId == recordId) {
        found = true;
        break;
      }
    }
    file.close();
    return found;
  }

  bool retireHourSourcesForDay(const RecordHeader& dayHeader) {
    const uint32_t dayIndex = dayHeader.elapsedStartMs / (24UL * 60UL * 60UL * 1000UL);
    uint16_t count = 0;
    File file = LittleFS.open(pathFor(TIER_HOUR), FILE_READ);
    if (!file) return false;
    for (uint16_t slot = 0; slot < HOUR_SLOTS; slot++) {
      RecordHeader header{};
      if (!readHeaderAt(file, TIER_HOUR, slot, header) || !isLiveHeader(header) ||
          header.sessionId != dayHeader.sessionId ||
          header.elapsedStartMs / (24UL * 60UL * 60UL * 1000UL) != dayIndex ||
          (_pinnedRecordId != 0 && header.recordId == _pinnedRecordId)) continue;
      if (count < HOUR_SLOTS) _hourRetireScratch[count++] = slot;
    }
    file.close();
    for (uint16_t i = 0; i < count; i++) {
      if (!invalidateSlot(TIER_HOUR, _hourRetireScratch[i])) return false;
    }
    return true;
  }

  bool recoverStagedDayRecord() {
    File stage = LittleFS.open("/pf_day_stage.bin", FILE_READ);
    if (!stage) return false;
    RecordHeader header{};
    const bool headerRead = stage.seek(0) && stage.read(reinterpret_cast<uint8_t*>(&header), sizeof(header)) == sizeof(header);
    if (!headerRead || !isLiveHeader(header)) {
      stage.close();
      return true;
    }
    uint8_t payload[SUMMARY_SLOT_BYTES - HEADER_BYTES]{};
    const bool validHeader = header.tier == TIER_DAY && header.payloadLength == 56 &&
      header.payloadLength <= sizeof(payload);
    const bool payloadRead = validHeader && stage.seek(HEADER_BYTES) &&
      stage.read(payload, header.payloadLength) == header.payloadLength;
    stage.close();
    if (!payloadRead || crc32(payload, header.payloadLength) != header.payloadCrc32) {
      incrementOverflow();
      return clearDayStage();
    }

    if (!dayRecordExists(header.recordId)) {
      int slot = findFreeSlot(TIER_DAY);
      if (slot < 0) {
        RecordHeader oldest{};
        uint16_t oldestSlot = 0;
        if (!findOldestInTier(TIER_DAY, oldest, oldestSlot, true)) return false;
        if (!invalidateSlot(TIER_DAY, oldestSlot)) return false;
        incrementOverflow();
        slot = oldestSlot;
      }
      if (!writeToSlot(TIER_DAY, static_cast<uint16_t>(slot), header, payload)) return false;
    }
    // A reset may have happened after the daily replacement was committed but
    // before its source hour records were retired. Repeating this cleanup is safe.
    if (!retireHourSourcesForDay(header)) return false;
    return clearDayStage();
  }

  bool writeDaySummary(RecordHeader header, const uint8_t* payload) {
    if (!recoverStagedDayRecord()) return false;
    header = withNewRecordId(header);
    // Stage every daily summary, not only replacements at capacity. This also
    // lets boot-time recovery finish source cleanup if power fails after the
    // target slot is committed but before its hourly source records are retired.
    if (!writeDayStage(header, payload)) return false;

    int slot = findFreeSlot(TIER_DAY);
    if (slot < 0) {
      RecordHeader oldest{};
      uint16_t oldestSlot = 0;
      if (!findOldestInTier(TIER_DAY, oldest, oldestSlot, true)) return false;
      if (!invalidateSlot(TIER_DAY, oldestSlot)) return false;
      incrementOverflow();
      slot = oldestSlot;
    }
    if (!writeToSlot(TIER_DAY, static_cast<uint16_t>(slot), header, payload)) return false;
    if (!retireHourSourcesForDay(header)) return false;
    return clearDayStage();
  }

  bool compactOldestSummaryToCoarser(uint8_t sourceTier, uint8_t targetTier,
                                     uint32_t intervalMs, uint8_t expectedSourceRecords) {
    RecordHeader oldest{};
    uint16_t oldestSlot = 0;
    if (!findOldestInTier(sourceTier, oldest, oldestSlot, true)) return false;
    const uint32_t intervalIndex = oldest.elapsedStartMs / intervalMs;

    double redSum = 0.0, redSecondMoment = 0.0;
    double irSum = 0.0, irSecondMoment = 0.0;
    uint32_t redMin = UINT32_MAX, redMax = 0, irMin = UINT32_MAX, irMax = 0;
    uint64_t ppgCount = 0, originalPpgCount = 0, imuCount = 0;
    double accelSquareSum = 0.0, gyroSquareSum = 0.0;
    uint32_t elapsedEndMs = oldest.elapsedStartMs;
    uint16_t grouped = 0;
    uint16_t* sourceSlots = (sourceTier == TIER_MINUTE) ? _minuteSlotScratch : _hourSlotScratch;
    const uint16_t sourceSlotCapacity = (sourceTier == TIER_MINUTE) ? MINUTE_SLOTS : HOUR_SLOTS;
    uint32_t inheritedFlags = 0;

    File sourceFile = LittleFS.open(pathFor(sourceTier), FILE_READ);
    if (!sourceFile) return false;
    for (uint16_t slot = 0; slot < slotCount(sourceTier); slot++) {
      RecordHeader header{};
      if (!readHeaderAt(sourceFile, sourceTier, slot, header) || !isLiveHeader(header) ||
          header.sessionId != oldest.sessionId || header.elapsedStartMs / intervalMs != intervalIndex ||
          (_pinnedRecordId != 0 && header.recordId == _pinnedRecordId)) continue;
      if (!readPayload(sourceTier, slot, header, _mediumScratch, sizeof(_mediumScratch))) continue;
      if (header.payloadLength != 56) continue;

      const uint32_t rowPpg = readU32(&_mediumScratch[4]);
      const uint32_t rowOriginalPpg = readU32(&_mediumScratch[52]);
      const uint32_t rowImu = readU32(&_mediumScratch[8]);
      const uint32_t redMean = readU32(&_mediumScratch[12]);
      const uint32_t redStd = readU32(&_mediumScratch[16]);
      const uint32_t rowRedMin = readU32(&_mediumScratch[20]);
      const uint32_t rowRedMax = readU32(&_mediumScratch[24]);
      const uint32_t irMean = readU32(&_mediumScratch[28]);
      const uint32_t irStd = readU32(&_mediumScratch[32]);
      const uint32_t rowIrMin = readU32(&_mediumScratch[36]);
      const uint32_t rowIrMax = readU32(&_mediumScratch[40]);
      const uint32_t rowEnd = readU32(&_mediumScratch[0]);
      const uint16_t accelRms = readU16(&_mediumScratch[44]);
      const uint16_t gyroRms = readU16(&_mediumScratch[46]);
      inheritedFlags |= readU32(&_mediumScratch[48]) & 0x03UL;

      if (rowPpg) {
        redSum += static_cast<double>(redMean) * rowPpg;
        redSecondMoment += (static_cast<double>(redStd) * redStd + static_cast<double>(redMean) * redMean) * rowPpg;
        irSum += static_cast<double>(irMean) * rowPpg;
        irSecondMoment += (static_cast<double>(irStd) * irStd + static_cast<double>(irMean) * irMean) * rowPpg;
        if (rowRedMin < redMin) redMin = rowRedMin;
        if (rowRedMax > redMax) redMax = rowRedMax;
        if (rowIrMin < irMin) irMin = rowIrMin;
        if (rowIrMax > irMax) irMax = rowIrMax;
      }
      if (rowImu) {
        accelSquareSum += static_cast<double>(accelRms) * accelRms * rowImu;
        gyroSquareSum += static_cast<double>(gyroRms) * gyroRms * rowImu;
      }
      ppgCount += rowPpg;
      originalPpgCount += rowOriginalPpg ? rowOriginalPpg : static_cast<uint64_t>(rowPpg) * 4ULL;
      imuCount += rowImu;
      if (rowEnd > elapsedEndMs) elapsedEndMs = rowEnd;
      if (grouped < sourceSlotCapacity) sourceSlots[grouped++] = slot;
    }
    sourceFile.close();
    if (grouped == 0) return false;
    uint8_t output[56] = {0};
    writeU32(&output[0], elapsedEndMs);
    const uint32_t outputPpg = (ppgCount > UINT32_MAX) ? UINT32_MAX : static_cast<uint32_t>(ppgCount);
    const uint32_t outputImu = (imuCount > UINT32_MAX) ? UINT32_MAX : static_cast<uint32_t>(imuCount);
    writeU32(&output[4], outputPpg);
    writeU32(&output[8], outputImu);

    const uint32_t redMean = ppgCount ? static_cast<uint32_t>(redSum / ppgCount) : 0;
    const uint32_t irMean = ppgCount ? static_cast<uint32_t>(irSum / ppgCount) : 0;
    const double redVariance = ppgCount ? (redSecondMoment / ppgCount) - (static_cast<double>(redMean) * redMean) : 0.0;
    const double irVariance = ppgCount ? (irSecondMoment / ppgCount) - (static_cast<double>(irMean) * irMean) : 0.0;
    writeU32(&output[12], redMean);
    writeU32(&output[16], ppgCount ? static_cast<uint32_t>(sqrt(redVariance > 0.0 ? redVariance : 0.0)) : 0);
    writeU32(&output[20], ppgCount ? redMin : 0);
    writeU32(&output[24], ppgCount ? redMax : 0);
    writeU32(&output[28], irMean);
    writeU32(&output[32], ppgCount ? static_cast<uint32_t>(sqrt(irVariance > 0.0 ? irVariance : 0.0)) : 0);
    writeU32(&output[36], ppgCount ? irMin : 0);
    writeU32(&output[40], ppgCount ? irMax : 0);
    writeU16(&output[44], imuCount ? static_cast<uint16_t>(sqrt(accelSquareSum / imuCount)) : 0);
    writeU16(&output[46], imuCount ? static_cast<uint16_t>(sqrt(gyroSquareSum / imuCount)) : 0);
    const uint32_t targetLevel = (targetTier == TIER_HOUR) ? 1UL : 2UL;
    const uint32_t flags = inheritedFlags | (grouped < expectedSourceRecords ? 0x01UL : 0UL) |
      (imuCount == 0 ? 0x02UL : 0UL) | (targetLevel << 8);
    writeU32(&output[48], flags);
    writeU32(&output[52], originalPpgCount > UINT32_MAX ? UINT32_MAX : static_cast<uint32_t>(originalPpgCount));

    RecordHeader target = oldest;
    target.tier = targetTier;
    target.ppgCount = (ppgCount > 65535UL) ? 65535 : static_cast<uint16_t>(ppgCount);
    target.reserved = (originalPpgCount > 65535UL) ? 65535 : static_cast<uint16_t>(originalPpgCount);
    target.imuCount = (imuCount > 65535UL) ? 65535 : static_cast<uint16_t>(imuCount);
    target.flags = 0; // Summary tiers use the 32-bit payload count, not waveform flags.
    target.elapsedStartMs = intervalIndex * intervalMs;
    target.payloadLength = sizeof(output);
    target.payloadCrc32 = crc32(output, sizeof(output));
    if (targetTier == TIER_DAY) {
      if (!writeDaySummary(target, output)) return false;
    } else {
      if (!makeSpaceFor(targetTier)) return false;
      const int freeSlot = findFreeSlot(targetTier);
      if (freeSlot < 0 || !writeToSlot(targetTier, static_cast<uint16_t>(freeSlot), withNewRecordId(target), output)) return false;
    }

    // Clear source records only after the coarser aggregate is committed.
    for (uint16_t i = 0; i < grouped; i++) {
      if (!invalidateSlot(sourceTier, sourceSlots[i])) {
        Serial.println("WARNING: Coarser summary committed but a source summary slot could not be invalidated.");
      }
    }
    return true;
  }
};
