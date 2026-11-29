# Limitations, privacy and responsible use

## Measurement limitations

- The prototype has been evaluated on a small number of recordings from one wearer. The results demonstrate engineering feasibility and do not establish population-level performance.
- Pulse-rate outputs are algorithmic PPG estimates. There is no clinical validation or systematic simultaneous reference-device study.
- Breathing-rate values are exploratory estimates from respiratory modulation in PPG. No independent breathing reference has validated accuracy.
- The processor does not distinguish intentional/deep breathing from natural breathing.
- No calibrated SpO₂ percentage or blood-pressure output is provided.
- Motion labels and the movement score are heuristic outputs, not validated activity recognition. Gentle head movement can overlap with other general movement.
- The PPG/IMU association is coarse timestamp matching based on a first-sample sync marker and nominal sample periods. It is not precision synchronisation and is unsuitable for PTT claims.
- Sample loss remains present in recordings and is reported rather than interpolated away.

## Embedded archive limitations

- The ESP32 archive is bounded by a 2.125 MiB LittleFS partition. It retains a short high-resolution waveform window, a longer compact waveform window, and progressively coarser signal/motion summaries. It is not a full-day raw-data logger.
- Summary tiers do not preserve beat timing and cannot support retrospective HRV, SpO₂, respiratory-rate or PTT calculation.
- A power loss may discard the current uncommitted RAM block (up to approximately 10 seconds). Previously committed blocks remain available for reconnect recovery.
- The daily summary ring has 5,000 slots and groups buckets by session elapsed time rather than a shared calendar-day boundary. It corresponds to about 13.7 years only if one bucket-producing session occurs per day; multiple sessions per day consume multiple slots. At capacity it overwrites the oldest unpinned daily bucket and increments the overflow counter. A staging slot protects this replacement from an ordinary interrupted write, but physical power-cut validation is still outstanding.
- The device's elapsed-millisecond clock uses a 32-bit field and wraps after approximately 49.7 days of uninterrupted capture.
- Commit-before-delete ordering and CRC validation are implemented, but controlled power-cut tests, flash endurance tests and sustained BLE transfer tests have not been performed on the physical board.
- The `OfflineArchive.h` archive component has passed a strict host C++ compile and synthetic compaction test against local API shims. The `.ino` sketch has not been compiled using Arduino-ESP32, nor has the device completed physical acceptance testing.

## Privacy and data handling

The application stores recordings locally in the browser's IndexedDB database and does not upload sensor data to a cloud service. The ESP32's local flash archive is a temporary recovery layer; synchronised data is then stored in the phone browser. Browser data can still be lost through browser cleanup, profile reset, device loss or user deletion. Users should export backups to a separate secure location and should treat the files as sensitive personal data.

Raw physiological recordings from individual sessions are not included in the public repository. Aggregate motion-replay tables and figures are de-identified engineering summaries; they are provided to make the limited evaluation reproducible without distributing the underlying raw PPG records.

## Intended use

PulseFrame is intended for research, embedded-systems education and exploratory wearable-sensing development. It is not intended to diagnose, prevent, monitor, predict or treat any disease or medical condition. Do not use it for emergency decisions or to change medical care.
