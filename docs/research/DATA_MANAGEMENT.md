# Data management and offline archive

## Storage model

PulseFrame has two storage layers with different responsibilities:

- **XIAO ESP32-C3:** a bounded recovery archive for data captured while the phone is disconnected. The firmware progressively reduces the resolution of older records so the archive remains within a fixed flash partition.
- **Phone browser:** the primary long-term store. The web application commits recovered and live records to IndexedDB, applies its own retention policy, and supports versioned export/restore.

The ESP32 archive is not a full-day raw waveform logger. It preserves the newest measurements at higher resolution and older measurements as progressively coarser signal/motion summaries.

## ESP32 flash partition and tiers

The included `firmware/PulseFrame_ESP32C3/partitions.csv` allocates a 2.125 MiB `spiffs` data partition to LittleFS. The partition is mounted using the Arduino-ESP32 LittleFS interface. It is separate from NVS, which stores small counters and configuration values; record IDs are reserved in batches of 128 to avoid persisting the counter for every block. The app partition is 1.75 MiB; an actual Arduino build must fit inside this limit.

The firmware preallocates fixed-size ring files. When a tier runs out of free slots, its oldest records are compacted into the next tier. A replacement is committed with its CRC and valid header before source slots are invalidated.

| Tier | Slots | Slot size | Approximate retained content |
|---|---:|---:|---|
| Raw | 30 | 10,240 B | 5 minutes at 100 Hz PPG and 25 Hz IMU, in 10-second blocks |
| Medium | 180 | 2,048 B | 30 minutes at 25 Hz PPG and 5 Hz IMU, in 10-second blocks |
| Minute | 2,500 | 128 B | Up to 2,500 minute buckets (41.7 hours of accumulated capture-time buckets) |
| Hour | 1,500 | 128 B | Up to 1,500 hourly buckets (62.5 days of accumulated capture-time buckets) |
| Day | 5,000 | 128 B | Up to 5,000 session-relative day buckets; about 13.7 years only at one bucket-producing session per day |

The five data rings plus a 128-byte daily-compaction staging slot occupy 1,827,968 bytes of the 2,228,224-byte LittleFS partition; the remaining 400,256 bytes are available for filesystem metadata and operational overhead. These values describe bucket-slot capacity, not guaranteed calendar retention or exact elapsed recording duration. Minute, hour and day buckets are grouped by device session and elapsed time; the day tier is not aligned to midnight or shared across separate sessions. Multiple sessions per day can therefore consume multiple day slots, and a short session can still create a partial minute/hour/day bucket. The 5,000-slot daily tier overwrites its oldest unpinned bucket when full and increments the device overflow counter. A fixed staging slot protects the previous daily record while a replacement is being committed, allowing interrupted replacement to be completed on the next boot.

### What compaction preserves

- **Raw tier:** original 18-bit RED/IR samples plus timestamped six-axis IMU samples.
- **Medium tier:** each group of four PPG samples is averaged to 25 Hz; IMU records are reduced to approximately 5 Hz. The exact represented original 100 Hz PPG count is retained in the header, and the exact original 25 Hz IMU count is carried in the waveform-tier flags byte so partial blocks are not rounded to a nominal rate.
- **Minute, hour and day tiers:** RED/IR mean, standard deviation, minimum and maximum; exact represented original PPG and 25 Hz IMU sample counts; IMU dynamic-acceleration RMS and gyroscope RMS; and flags for incomplete or unavailable data. The RMS values are calculated from the medium tier's retained approximately 5 Hz IMU samples, with represented sample counts used as duration weights when summaries are combined.

The summary tiers do not preserve the waveform. They cannot be used to reconstruct beat timing, HRV, calibrated SpO₂, or respiration. The browser may attempt exploratory pulse analysis from raw or medium waveform blocks when a sufficiently long window is available; it does not fabricate pulse, SpO₂ or respiratory values from the summary tiers.

## Disconnect capture and reconnect transfer

While a recording is active and BLE is disconnected, the firmware continues acquiring PPG and IMU into a 10-second RAM block. It commits completed blocks to the LittleFS raw ring. On reconnection, the browser subscribes to the archive data characteristic and requests records one at a time. The firmware sends each record as 20-byte notifications compatible with the default ATT payload size.

The transfer uses archive protocol v1:

1. The browser requests the next oldest committed record.
2. The device transmits a three-frame header, indexed 16-byte payload fragments, and an END frame containing payload length and CRC32. Each notification is checked against NimBLE's send result; if the stack cannot queue a frame, the firmware retains the frame index and retries it rather than silently advancing. ACK/EMPTY/error responses are also retried while the connection remains active.
3. The browser validates the frame structure and checksum, prepares the local session update and data chunk, and commits both in one IndexedDB read/write transaction.
4. Only after the transaction completes does the browser send the record-ID acknowledgement. The device then invalidates the acknowledged slot.
5. The device replies with a record-ID ACK confirmation. The browser requests the next record only after a matching success confirmation. A record currently being transmitted is pinned against compaction until ACK processing or disconnect. If the BLE link is lost before acknowledgement, the record remains on the device and is sent again on a later reconnect. A unique device-block key makes a repeated phone commit idempotent.

The browser drains already committed records before asking the firmware to flush the current partial RAM block. Live PPG/IMU streaming remains paused until the device has drained the archive backlog, so the app may show synchronisation without live readings during a long recovery transfer. Once the durable backlog is drained, the firmware flushes that partial block once and resumes the live BLE stream; the browser queues live packets during archive transfer and processes them afterward.

### Failure and interruption behaviour

- If the archive is full, older records move to coarser tiers. When the daily tier itself fills, the oldest unpinned daily summary is replaced through the staging slot and the overflow counter increases.
- Corrupt records or unrecoverable slot failures increment the overflow counter. The app reports device-side write failures, overwritten/corrupt records, and interrupted sessions.
- A flash-write failure produces an explicit archive error response. The device does not send an empty-archive response in place of a failed write.
- A power loss can destroy the current, not-yet-committed RAM block (at most approximately 10 seconds of capture). Previously committed LittleFS records remain eligible for recovery. After reboot, a recording that was active is marked interrupted; acquisition does not automatically resume.
- The commit-before-delete ordering and daily replacement staging are designed to tolerate interruption between compaction steps, but physical power-cut testing on the target board has not yet been performed.
- The device uses 32-bit elapsed-millisecond and PPG sample-index fields. A single uninterrupted stream longer than about 49.7 days would wrap the elapsed-millisecond field; normal recording sessions are expected to be substantially shorter.

## Phone-side IndexedDB retention

The browser database is `PulseFrameDB` (schema version 4). It stores session metadata and chunked data, including live samples and recovered device archive records. Device records are keyed by device session and record ID for duplicate detection. Archive import commits the session snapshot and chunk atomically before acknowledging the ESP32.

The default retention policy keeps full-resolution raw samples for **7 days**. The wearer can choose 3, 7, 14 or 30 days. Compact 25 Hz waveforms are retained for up to 30 days. Detailed two-second analysis points are retained for 90 days and older metric windows are rolled into daily aggregates that preserve counts, means, minima/maxima, quality distributions and still-period pulse summaries where available. Device minute, hourly and daily signal-summary chunks are merged into one daily signal-aggregate row after 365 days when their represented PPG interval is wholly unique. A summary that overlaps a waveform or another summary contributes only its uncovered sample-coverage metadata; its whole-record optical/motion statistics are excluded from the daily aggregate because those statistics cannot be split accurately without the source waveform. The session tracks the count of such overlapping summaries. The updated session aggregate and deletion of its source summary chunks occur in a single IndexedDB read/write transaction; this avoids maintaining an ever-growing per-record deduplication list and ensures an aborted cleanup leaves both aggregate and source chunks unchanged. Legacy v4.1 summary chunks without the v4.2 eligibility marker retain best-effort roll-up compatibility.

Phone-side daily aggregates are analytical summaries of data already committed to IndexedDB. They are separate from the ESP32's fixed flash tiers. They do not downsample an old waveform into a new waveform; the old raw chunks are deleted after their relevant summary has been retained.

## Backup and restore

The Settings screen exports a versioned JSON archive using format `pulseframe-local-backup`, schema version `3`, app version and a `sessions` array. The export includes session metadata and all local chunks still retained, including recovered device records and compact summaries. Restore validates identifiers, session/chunk relationships and supported schema versions before importing. Schema versions 1 and 2 and legacy unversioned exports are accepted for compatibility. The backup is JSON rather than a compressed ZIP.

A backup stored only in the browser is not independent protection against phone loss or browser-data removal. Export backups to a separate, secure location. Recordings contain sensitive physiological data.

## Browser storage persistence and quotas

The app reports browser storage usage/quota and offers a user-initiated `navigator.storage.persist()` request. Browser persistence may be denied; without a persistence grant, IndexedDB is best-effort storage and may be evicted according to browser/platform policy. Even with persistence, site data can be cleared by the user or browser profile reset. A failed IndexedDB write is tracked at session level as saved, partial or not saved, and the UI warns that subsequent raw samples are not being persisted.

## Partition installation

The `partitions.csv` file is stored beside the `.ino` sketch. The Arduino-ESP32 build system supports a sketch-local `partitions.csv` and uses it instead of the selected predefined table. The table must be included when building and flashing the firmware; switching partition layouts can erase or make existing filesystem data inaccessible. Existing archive data should be exported/synchronised before reflashing with a changed partition table. The current table includes a 1.75 MiB application partition, so the resulting firmware binary must be checked against that size.

## Validation status

Automated tests cover archive packet assembly, CRC validation, exact PPG/IMU sample-count handling, duplicate imports, partial summary overlap and phone-side retention/backup validation. The `OfflineArchive.h` header was compiled with `g++ -std=c++17 -Wall -Wextra -Werror` against local Arduino, LittleFS and Preferences host shims, then exercised with synthetic data through raw-to-medium-to-minute compaction. This does not compile the `.ino` sketch against the Arduino-ESP32 core and does not validate physical LittleFS behaviour, timing, flash wear, BLE throughput, or power-failure recovery. Those checks remain necessary before treating the implementation as production-ready.
