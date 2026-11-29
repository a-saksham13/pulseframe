# Data management, retention and offline buffering

## Current phone-side data model

PulseFrame uses IndexedDB in the browser origin. It stores:

- Session metadata and lifecycle status.
- Derived PPG metric windows and session summaries.
- Raw PPG sample rows and raw/derived IMU sample rows in session-associated chunks.
- Signal-gap and optical-contact events, motion summaries and coarse PPG/IMU association results.

No cloud database, user account or backend API is used by the current application.

## Raw-sample retention

The default raw sample retention period is **7 days**. The user can select 3, 7, 14 or 30 days. On application startup, before connecting, and after a session completes, the app checks completed sessions against the selected age limit. For expired sessions, it deletes the associated raw sample chunks and marks raw data as pruned. Session metadata, derived metrics and motion summaries remain available for history and insights.

This is deletion of raw chunks after a configurable age; it is not a progressive downsampling pipeline. The current release does not aggregate old metric windows into daily averages. A future long-term archive could add a daily summary layer if multi-year use becomes a requirement.

## Backup and restore

The Settings screen exports a versioned JSON archive with format `pulseframe-local-backup`, schema version `1`, app version and a `sessions` array. Each entry contains one session and any raw sample chunks still retained for it. Restore validates the backup structure, identifiers, chunk/session relationships and supported schema version before asking for confirmation. The database stores the replacement in one IndexedDB read/write transaction, after which the currently selected raw-retention policy is applied to the restored sessions. Legacy unversioned PulseFrame exports are accepted by the validator.

The current restore path supports files up to 250 MB. The backup format is a JSON archive, not a compressed ZIP. Keep backups in a separate location; a backup stored only on the phone is not independent protection against phone loss or browser-data cleanup.

## Browser storage persistence

The app displays the browser's reported storage usage/quota and exposes a user-initiated `navigator.storage.persist()` request. Browser persistence may be denied; without a persistence grant, IndexedDB is best-effort storage and may be evicted according to browser/platform policy. Even when persistence is granted, the user can clear site data or remove the browser profile. Regular external backups remain necessary.

The app stops attempting further raw-chunk writes after the first IndexedDB write failure in a session, surfaces a clear warning, and records whether the raw archive was saved, partially saved or not saved. Live estimates may continue, but new raw samples are not silently treated as persisted. On a page reload during an active session, already committed chunks remain available and the session is marked interrupted/partial. A full browser-storage quota can interrupt data preservation; users should export the data that was saved and free storage rather than assume new data is safely archived. A backup taken during an active session flushes the current pending sample queues and session metadata before building the archive.

## Current BLE-disconnect behaviour

The current ESP32 firmware is not an offline logger. Its disconnect callback sets both `clientConnected` and `streaming` false. The main loop continues draining the MAX30102 FIFO with sample retention disabled, and the IMU sampling function returns unless a BLE client is connected and streaming. Samples generated during a disconnection are therefore lost and are not later transferred to the phone.

## Capacity estimate

A compact raw-data estimate is:

- PPG: 100 samples/s × 6 bytes for 18-bit RED and IR values ≈ 600 bytes/s.
- IMU: 25 samples/s × 16 bytes for elapsed time plus six 16-bit axes ≈ 400 bytes/s.
- Combined minimum: approximately 1,000 bytes/s before packet headers, file-system metadata, record indices, database overhead or JSON expansion.

At this lower-bound representation, eight hours is approximately 28.8 MB and one day is approximately 86.4 MB. The BLE notification payload traffic is closer to 1,500 bytes/s (roughly 1,000 B/s PPG notifications plus 500 B/s IMU notifications), or about 43.2 MB over eight hours. The XIAO ESP32-C3 board has 4 MB of onboard flash in total, and some of that is consumed by firmware, bootloader, partition table and other storage. It cannot serve as a full-day raw archive.

## Recommended bounded offline-spool design

For the next hardware/firmware revision, the simplest defensible design is a short outage buffer on a dedicated wear-levelled file-system partition, with the phone remaining the long-term archive:

1. Capture PPG and IMU continuously into compact blocks of a few seconds while disconnected.
2. Give every block a session identifier, monotonically increasing sequence number, first PPG index, time range, sample counts, format version and checksum.
3. On reconnect, the phone requests blocks after its last committed sequence number. Transfer blocks in bounded BLE packets and resume after interruption.
4. The phone validates the block, writes it to an IndexedDB transaction, waits for transaction completion, then sends an explicit acknowledgement.
5. The ESP32 deletes a block only after receiving the acknowledgement for that committed block. Repeated blocks must be idempotently deduplicated on the phone.
6. On buffer exhaustion, preserve an explicit overflow/gap record. Do not silently label the resulting session as continuous.

NVS should remain for small configuration values, not continuous raw-data logging. A LittleFS or suitable wear-levelled file-system partition is more appropriate for a log spool, subject to verification of the selected Arduino core, partition layout, write patterns and power-loss behaviour. A five-minute buffer at the approximate BLE payload rate would require around 450 kB before filesystem overhead; ten minutes would be around 900 kB. Whether that fits alongside the firmware and OTA partition must be confirmed from the actual partition table and flash image. If several hours of offline raw capture is required, use external flash or microSD, or reduce the stored data to carefully validated on-device features.

This design is a recommendation only. No ESP32 offline spool, replay, acknowledgement or disconnect recovery is implemented in the current codebase. It requires firmware changes, a versioned BLE transfer protocol, phone-side deduplication and physical disconnect/power-loss testing before it can be called complete.
