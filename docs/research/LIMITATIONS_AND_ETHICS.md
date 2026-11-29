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
- The M3.0.4 browser baseline change was evaluated by offline replay. The repository's test suite does not replace an Arduino firmware build or a physical device acceptance test.

## Privacy and data handling

The application stores recordings locally in the browser's IndexedDB database and does not upload sensor data to a cloud service. Local storage can still be lost through browser cleanup, profile reset, device loss or user deletion. Users should export backups to a separate secure location and should treat the files as sensitive personal data.

Raw physiological recordings from individual sessions are not included in the public repository. The aggregate motion-replay tables and figures are de-identified engineering summaries; they are provided to make the limited evaluation reproducible without distributing the underlying raw PPG records.

## Intended use

PulseFrame is intended for research, embedded-systems education and exploratory wearable-sensing development. It is not intended to diagnose, prevent, monitor, predict or treat any disease or medical condition. Do not use it for emergency decisions or to change medical care.
