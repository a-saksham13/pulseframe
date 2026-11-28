# PulseFrame M3.0.2 — session-calibrated motion and shared-clock alignment

## Summary

M3.0.2 completes the Phase-3 software/hardware integration changes identified by replaying the user's four motion-condition recordings.

## Changes

### 1. Baseline calibration

- Global fallback seeded from Session 17 resting data: acceleration dynamic RMS p95 ~3.04 mg and gyro dynamic RMS p95 ~0.132 °/s.
- Conservative fallback stationary limits: 5.0 mg and 0.25 °/s.
- Automatic 5-second session calibration (125 samples at 25 Hz), split into five 1-second blocks.
- Accept only if calibration p90 <= 6 mg acceleration and <= 0.30 °/s gyro.
- Accepted session limits use robust median/MAD with global fallback floors.
- Rejected calibration retains global fallback thresholds.
- An IMU stream gap during calibration restarts the 5-second baseline; gaps after calibration reset only the rolling feature window.

### 2. Motion classification

- `STATIONARY`: both dynamic RMS features at or below the active baseline limits.
- `LOW_LEVEL_MOTION`: above stationary limits but below general-motion criteria.
- `GENERAL_MOTION`: acceleration dynamic RMS >= 15 mg or gyro dynamic RMS >= 3 °/s, unless walking-like criteria take precedence.
- `WALKING_LIKE`: acceleration dynamic RMS >= 30 mg, autocorrelation periodicity >= 0.35 and dominant movement frequency 0.7–3.0 Hz.
- `CALIBRATING` and `WARMING_UP` indicate unavailable classifications.
- These are experimental engineering heuristics. Head movement and recovery are not reliably separable in the supplied data and are deliberately grouped as low-level motion.

### 3. PPG/IMU timestamp alignment

- Added PPG sync GATT characteristic `9f7a0006-8f2b-4d9a-a3c1-6f5e2a1b0001`.
- Firmware sends/stores the elapsed timestamp of the first actual PPG FIFO sample on the ESP32 stream clock also used by IMU packets.
- Browser subscribes before START, buffers early PPG packets until sync is received, and reads the sync characteristic as a fallback if a notification is missed.
- PPG time = first PPG sample elapsed time + sample index / 100 Hz.
- PPG samples associate with the nearest IMU feature within 120 ms; signed residual and alignment coverage are stored.
- A zero-offset fallback is explicitly marked unaligned if sync cannot be recovered.
- PPG v1 and IMU v1 packet formats are unchanged.

### 4. Session/history improvements

- Store baseline calibration values, acceptance/rejection, fallback source, thresholds, PPG sync source/status, number of aligned/unaligned PPG samples and alignment coverage.
- Export the shared-clock PPG time, relative sample time, sync offset, motion elapsed time and signed association residual.
- Session detail shows alignment and baseline diagnostics.

## Compatibility

M3.0.2 requires the matching firmware and website for explicit sync. The browser can still connect to older firmware, but such sessions use an explicitly labelled zero-offset assumption and should not be treated as precisely aligned.

## Limitations

The shared ESP32 stream clock provides coarse Phase-3 association, not precision sample synchronization. The PPG timestamp is taken when the first FIFO sample is read and subsequent PPG times are reconstructed at nominal 100 Hz. Do not use for PTT claims. Motion states are not validated activity-recognition labels and do not automatically invalidate PPG.

### 5. Calibration interruption handling

- An IMU sample gap during the initial 5-second calibration restarts the calibration window so it is based on a contiguous block.
- A gap after an accepted/rejected baseline only resets the rolling feature window and preserves the selected baseline.
