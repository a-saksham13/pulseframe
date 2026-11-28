# PulseFrame M3.0.3 release notes

## Summary

M3.0.3 is a Phase-3 refinement release for motion-aware PPG monitoring. It updates the stationary baseline and motion classifier, fixes the PPG-to-IMU association bias caused by asynchronous BLE notifications, and makes the firmware's stop path drain the remaining MAX30102 FIFO samples before closing a recording.

**Both the ESP32 firmware and the website must be updated.** The GATT UUIDs and PPG/IMU packet layouts are unchanged. Existing IndexedDB stores remain compatible; no database migration is required.

## Changes

### 1. Session-adaptive motion baseline

- The calibration acceptance limit for the p90 gyroscope feature across five 1-second blocks increases from 0.30 to 0.55 °/s.
- The calibration acceleration p90 acceptance limit remains 6 mg.
- Accepted sessions use their own median and MAD to establish stationary limits:
  - acceleration: `max(5.0 mg, median + max(5 × MAD, 1.0 mg))`
  - gyroscope: `max(0.12 °/s, median + max(5 × MAD, 0.05 °/s))`
- Sessions that do not pass the stationary calibration use a global fallback of 5.0 mg acceleration RMS and 0.85 °/s gyroscope RMS.
- The global fallback was selected from the supplied stationary sessions 17, 25 and 29. It is an engineering fallback for this prototype, not a population norm. Session calibration is preferred.
- If the first five seconds contain movement, calibration is rejected. Start each activity recording while stationary and begin the activity after the baseline window.

### 2. Deferred PPG/IMU association

- PPG is sampled nominally at 100 Hz and the IMU at 25 Hz. Their BLE notifications arrive asynchronously.
- M3.0.2 associated each PPG sample with the nearest IMU sample already received. That caused a systematic past-only bias.
- M3.0.3 queues PPG rows and metrics briefly. It waits until the latest IMU timestamp is at least 22 ms beyond the target PPG timestamp, or until a 250 ms timeout / stream end, then searches timestamped IMU history in both directions.
- An association is accepted only when the nearest IMU feature is within ±65 ms.
- PPG sample records retain the signed timing delta, absolute age and status (`MATCHED`, `NO_NEARBY_IMU`, or `NOT_AVAILABLE`). Session metadata records coverage and association-age summaries.
- The IMU history is preserved across short sample gaps while the rolling motion-feature window is reset. This keeps real neighbouring timestamps available for association without hiding the gap event.

### 3. Firmware stream-stop robustness

- The STOP path drains samples already in the MAX30102 FIFO and sends the final partial PPG packet before closing the stream.
- A duplicate `beginStreaming()` call was removed from the control command path.
- Serial startup text now identifies M3.0.3.

### 4. No BLE protocol changes

- Existing service and characteristic UUIDs are retained.
- Existing PPG v1 and IMU v1 notification payloads are retained.
- PPG stream-sync v1 is retained.
- M3.0.3 changes browser-side association timing, not the wire format.

## Replay against the supplied M3.0.2 recordings

The updated JavaScript motion processor was replayed against the eight supplied PPG/IMU sessions (finger and nose; rest, head movement, walking and recovery). Results are in `analysis/phase3_m3_0_3/`.

- Rest sessions 25 (finger) and 29 (nose) now pass calibration.
- Finger head-movement session 26 passes baseline calibration and is split between stationary and low-level motion windows, showing that the gentle movement is measurable but relatively subtle.
- Walking sessions 27 (finger) and 31 (nose) are predominantly classified as `WALKING_LIKE` / `GENERAL_MOTION`.
- Session 30 nose head movement is predominantly `GENERAL_MOTION`.
- Session 32 recovery is classified as low-level motion / warming-up because its initial five-second block does not pass the stationary calibration gate. This is consistent with the requirement that the wearer remain still during calibration; the user should begin the recording while stationary.
- Offline nearest-neighbour replay using the complete IMU timeline gives mean per-session PPG association coverage of approximately 99.90%, median nearest-time difference of 10–13 ms, and p95 of 17–20 ms. This is a replay target, not a live M3.0.3 hardware measurement.

## Limitations

- M3.0.3 timestamp association is intended for coarse Phase-3 motion/PPG analysis. It is not a precision sampling-clock design and must not be used for PTT claims.
- The five-second calibration assumes the glasses and head are stationary. It is rejected if the calibration window is active.
- Motion-state labels and scores are experimental rules, not validated activity recognition.
- High motion does not automatically invalidate PPG; the relationship between IMU features and PPG quality must be evaluated from aligned data.
- HR, respiratory estimates, SQI and RED/IR ratio remain experimental. No calibrated SpO₂ percentage is produced.
- Offline replay and automated tests do not replace a physical XIAO/Android acceptance test.
