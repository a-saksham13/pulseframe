# Changelog

## 4.2.2 — 2026-11-30
- Made Stop a device-confirmed operation. The browser sends the Stop command, then polls the existing 32-byte archive-status characteristic until both `recordingActive` and `archiveCaptureActive` are false for the same device session ID.
- The browser no longer swallows Stop-command errors or finalizes the local session when Stop cannot be confirmed. It keeps the session open, leaves Stop retryable, and gives the wearer an explicit instruction to remain connected.
- Reports a glasses-side flash-write failure at Stop as partial/not-saved raw data instead of implying that the full session was safely archived.
- Corrected the firmware disconnect log: it now distinguishes an active session continuing into the offline archive from an idle device with no active recording.
- Stop now reports whether its final offline block was committed, whether Preferences persisted the inactive flag, and refreshes readable device status after capture flags are cleared.
- Added automated tests for successful Stop confirmation, timeouts, missing status support and device-session changes. No BLE UUIDs or packet layouts changed.

## 4.2.1 — 2026-11-29
- Fixed archive notification backpressure handling. The firmware now checks the return value from NimBLE `notify()` and retries the same BEGIN/DATA/END frame when the stack cannot queue it, instead of advancing and leaving a hole in the browser's record assembly.
- Queues and retries ACK, EMPTY and archive-error response notifications when the BLE stack is temporarily unable to accept them; stale pending control responses are discarded on disconnect so they cannot leak into a later GATT session.
- Added bounded Serial Monitor diagnostics for archive transfer start/completion and notification backpressure, and version-bumped the app/service-worker cache so GitHub Pages clients receive the fix.
- Added static regression checks for retry-before-advance and queued control responses. This improves transport reliability but does not change the current policy of resuming live PPG/IMU only after the archive backlog is drained.

## 4.2.0 build compatibility fix — 2026-11-29
- Removed the `const` qualifier from `OfflineArchive::overflowCount()`. Arduino-ESP32 3.3.12 declares `Preferences::getUInt()` as a non-const member, so the previous accessor signature failed compilation. This is a source-compatibility fix only; it does not change archive data, BLE protocol, or runtime behaviour.
- Added a static regression check for the accessor signature.


## 4.2.0 — 2026-11-29

### Archive correctness and storage lifecycle
- Carried the exact original 25 Hz IMU sample count in the waveform-tier archive header while retaining approximately 5 Hz IMU waveform samples in the medium tier.
- Propagated original IMU coverage through minute/hour/day summaries; RMS values remain calculated from the retained waveform samples and are combined using represented sample counts as duration weights.
- Added a guard for the 10-second block's maximum of 250 IMU samples so the count fits the BLE archive header field.
- Changed phone-side long-term summary cleanup to fold minute, hourly and daily signal summaries into daily aggregates after 365 days.
- Made session aggregate updates and deletion of their source summary chunks one IndexedDB transaction, removing the unbounded per-summary deduplication-key array.
- Detected summary records that overlap already-imported waveform/summary coverage; their uncovered coverage is retained, but their inseparable whole-record optical/motion statistics are not counted again in long-term daily aggregates.
- Added regression tests for exact original IMU sample propagation, overlap-safe summary import and bounded phone-side signal-summary roll-up.

### Validation
- Re-ran the full Node.js regression suite.
- Compiled the actual `OfflineArchive.h` against local host shims with `-Wall -Wextra -Werror` and exercised 211 ten-second blocks through raw-to-medium-to-minute compaction, verifying that 1,500 original IMU samples are preserved in the minute record.
- Official Arduino-ESP32 build, board flashing, live BLE reconnect, and physical power-interruption tests remain outstanding.

## 4.1.0 — 2026-11-29

### ESP32 offline archive
- Added a dedicated LittleFS-backed archive using the sketch-local 4 MB XIAO ESP32-C3 partition table.
- Added fixed-capacity raw, medium, minute, hour and day rings with progressive compaction when each tier fills.
- Retained the newest waveform data at 100 Hz PPG / 25 Hz IMU, compacted older waveform data to 25 Hz PPG / approximately 5 Hz IMU, and aggregated older data into optical distribution and motion-intensity summaries.
- Added CRC-protected archive records and commit-before-source-invalidation compaction.
- Added BLE archive GET_NEXT, fragmented record, CRC/END, EMPTY, ERROR and explicit ACK-after-phone-commit protocol with a matching device confirmation frame.
- Pinned in-flight device records against compaction and separated the BLE transmit buffer from the active capture buffer.
- Added a durable staging slot for daily-summary replacement and boot-time completion after an interrupted compaction.
- Added reconnect recovery, phone-side device-block deduplication and coverage-aware handling of overlapping coarser summaries.
- Added status reporting for device capture, interrupted sessions, flash-write failure and archive overflow.

### Phone application and local data
- Added archive record decoding and import; session metadata and each archive chunk are committed atomically to IndexedDB before the firmware record is acknowledged.
- Added phone-side retention of raw/compact waveform records and daily metric/signal roll-ups, preserving derived summaries as older source chunks expire.
- Updated JSON backup schema to v3 while retaining import compatibility for v1, v2 and legacy backups.

### Documentation and validation
- Documented the partition layout, flash tier capacities, archive payloads and BLE protocol.
- Added automated tests for archive framing, CRC validation, exact sample-count propagation, duplicate import and summary overlap.
- Performed C++ syntax checking against local API stubs; this is not a full Arduino toolchain build or physical device validation.

### Known validation limits
- The firmware has not yet been built with the official Arduino-ESP32 toolchain, flashed to the board, or tested under physical BLE disconnect/reconnect and controlled power-loss conditions.
- A power loss can discard the current uncommitted RAM block (up to approximately 10 seconds); committed flash records are retained for recovery.
- The daily summary tier is finite. When full, it replaces the oldest unpinned daily bucket using a staging slot and increments the overflow counter. Daily buckets are session-relative rather than calendar-aligned.

## 4.0.0 — 2026-11-29

### Application
- Reworked the browser interface into Overview, History, Insights and Settings views.
- Removed sensor-location, activity-condition and breathing-protocol input from the end-user workflow; the current hardware uses a fixed eyewear mount and motion is inferred from the IMU.
- Replaced low-level live/debug panels with pulse, exploratory breathing, signal quality, optical contact, movement and pulse-trend views.
- Removed the uncalibrated RED/IR ratio from the end-user UI; no SpO₂ percentage is presented.
- Simplified per-session history and insight summaries.

### Local data
- Added configurable raw-sample retention (3, 7, 14 or 30 days; default 7 days), preserving session metadata and derived metric windows after raw chunks expire.
- Added storage-usage reporting and a user-initiated request for persistent browser storage.
- Added versioned JSON backup and validated restore, including compatibility for legacy unversioned PulseFrame backups; backups taken during a session flush queued samples first.
- Added session-level raw-data save status and a clear warning after IndexedDB write failure; retention is applied immediately after backup restore.
- Added a still-period pulse insight when quality-qualified PPG windows have a matched stationary IMU state.

### Repository
- Added architecture, hardware, signal-processing, data-management, experimental-evaluation and limitations documentation.
- Added a Node.js CI workflow and refreshed the public README with aggregate experimental plots.
- Excluded individual raw physiological recordings and per-recording private analysis outputs from the public release.

## M3.0.4 processing baseline

- Updated five-second stationary calibration gate using acceleration/gyro p90 and block-to-block MAD.
- Retained the M3.0.3 live PPG/IMU packet formats and deferred timestamp association.
- Replayed four short nose-mounted motion sessions through the JavaScript motion processor.

## M3.0.3 firmware and BLE

- Added PPG first-sample stream-sync timestamp sharing the ESP32 elapsed-time clock with IMU samples.
- Added deferred nearest-timestamp PPG/IMU association, 22 ms future-bracket wait and ±65 ms tolerance.
- Preserved timestamp history across short IMU gaps and drained the MAX30102 FIFO before stopping a stream.
