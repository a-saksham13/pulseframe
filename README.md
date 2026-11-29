# PulseFrame — Smart-Eyewear PPG and Motion Monitoring

PulseFrame is an open-source smart-eyewear research prototype that combines reflective photoplethysmography (PPG) and inertial sensing to investigate pulse-related signal processing, optical contact quality, movement-aware analysis, and local-first recording.

The prototype uses a MAX30102 optical sensor and an MPU6050 inertial sensor connected to a Seeed Studio XIAO ESP32-C3. A browser application receives the streams over Bluetooth Low Energy (BLE), processes them locally, and stores sessions in the phone browser's IndexedDB database.

> **Research prototype, not a medical device.** Pulse rate, breathing-rate and movement outputs are experimental estimates. They are not validated for diagnosis, treatment, emergency decisions, or medication changes. PulseFrame does not currently report a calibrated SpO₂ value or blood pressure.

<p align="center">
  <img src="docs/assets/glasses-assembled.jpg.jpeg" alt="Circuit on glasses photo" width="70%">
</p>

<p align="center">
  <img src="docs/assets/app-overview-tab.jpeg" alt="App overview tab screenshot" width="32%" />
  &nbsp;
  <img src="docs/assets/app-history-tab.jpeg" alt="App history tab screenshot" width="32%" />
</p>

## At a glance

- **Optical sensing:** MAX30102 red and infrared PPG, nominal 100 Hz.
- **Motion sensing:** MPU6050 three-axis acceleration and angular rate, nominal 25 Hz.
- **Embedded platform:** Seeed Studio XIAO ESP32-C3.
- **Wireless link:** BLE GATT notifications for live PPG/IMU streams plus a checksummed, acknowledged offline-archive protocol.
- **Application:** mobile-first static web app using Web Bluetooth; intended for Chrome on Android over HTTPS.
- **Processing:** browser-side PPG filtering, pulse estimation, quality/contact gating, exploratory respiratory-rate estimation, and heuristic motion classification.
- **Storage:** a bounded, progressively compacted LittleFS archive on the ESP32 and local IndexedDB on the phone, with configurable retention and versioned JSON backup/restore. No cloud service or account is required.

## System architecture

```mermaid
flowchart LR
  subgraph Sensors
    P[ MAX30102\nRED + IR PPG ]
    I[ MPU6050\nAccelerometer + Gyroscope ]
  end
  P -->|I²C| E[XIAO ESP32-C3\nAcquisition + timestamps]
  I -->|I²C| E
  E -->|BLE live stream| B[Android Chrome\nPulseFrame web app]
  E -->|BLE disconnected capture| F[(LittleFS\nbounded tiered archive)]
  F -->|CRC-fragmented sync + ACK| B
  B --> S[PPG processing\nHR + signal/contact quality]
  B --> M[IMU processing\nMotion features + labels]
  S --> D[(IndexedDB\nlocal sessions and samples)]
  M --> D
  D --> A[History, insights, exports\nand local backup]
```

The phone remains the long-term archive. While a recording is active and BLE is disconnected, firmware stores 10-second blocks in a bounded LittleFS archive. As storage tiers fill, the oldest data is progressively reduced from raw to medium-resolution waveforms and then minute/hour/day signal-and-motion summaries. On reconnect, records are transferred and acknowledged only after the browser commits them to IndexedDB. The ESP32 buffer is a bounded recovery layer, not an unlimited or full-day raw logger; see [Data management](docs/research/DATA_MANAGEMENT.md).

## Hardware

| Component | Role | Configuration |
|---|---|---|
| Seeed Studio XIAO ESP32-C3 | Microcontroller and BLE | Arduino-compatible ESP32-C3 board |
| MAX30102 breakout | Reflective PPG | RED + IR, nominal 100 Hz |
| GY-521 / MPU6050 | Frame motion | ±4 g accelerometer, ±500 °/s gyroscope, 10 Hz DLPF, nominal 25 Hz output |

Both sensors share the 3.3 V I²C bus. The current physical prototype uses a fixed eyewear sensor mount, so the end-user application does not ask the wearer to select a sensor location.

| XIAO ESP32-C3 | MAX30102 | GY-521 / MPU6050 |
|---|---|---|
| 3V3 | VIN/VCC | VCC |
| GND | GND | GND |
| D4 / GPIO6 / SDA | SDA | SDA |
| D5 / GPIO7 / SCL | SCL | SCL |

Expected I²C addresses: MAX30102 `0x57`, MPU6050 `0x68` (AD0 LOW). Use 3.3 V and a common ground. See [hardware and firmware notes](docs/hardware/M3_WIRING.md) for the wiring and library dependencies.

## Application

The web application is in [`docs/`](docs/). It is a static site and can be published with the included GitHub Pages workflow.

### User-facing sections

- **Overview:** connection state, pulse estimate, exploratory breathing estimate, signal quality, optical sensor contact, inferred movement, monitoring duration, and a pulse trend.
- **History:** saved sessions, per-session pulse summaries, coverage, trends, and deletion/export of session metadata.
- **Insights:** aggregate pulse and exploratory breathing estimates, still-period pulse where motion association is available, qualified pulse-window coverage, recording completeness, and the distribution of experimental movement labels.
- **Settings:** browser-storage status, a request for persistent browser storage, raw-sample retention, and backup/restore.

The wearer does not select an activity or breathing protocol. Movement is inferred from the IMU, and respiratory modulation is analysed automatically when the signal supports it. The current algorithm does not distinguish intentional deep breathing from natural breathing.

### Run locally

The website requires a secure context for Web Bluetooth. For normal use, publish it over HTTPS and open it in Chrome on Android. For local interface development, serve `docs/` with a static server; a local `localhost` origin is also considered secure by modern browsers, but BLE device access remains browser/platform dependent.

```bash
# From the repository root
python -m http.server 8000 --directory docs
```

Open `http://localhost:8000` on a supported development browser. This local server is for UI inspection; the expected hardware workflow is Chrome on Android over HTTPS.

## Firmware and BLE protocol

The included firmware and browser application are **v4.2.2**. The browser motion-processing baseline is based on the M3.0.4 evaluation. Firmware v4.2.2 retains the original PPG v1, IMU v1 and stream-sync v1 packet layouts and adds offline archive protocol v1 on three new GATT characteristics.

Version 4.2.1 added notification backpressure handling to the archive sender: the firmware advances a transfer frame only after NimBLE accepts the notification, and retries temporary queue failures. Archive ACK/EMPTY/error responses are likewise retried while connected. During recovery, live readings remain paused until the device has drained its saved backlog; the web UI reports per-block save and acknowledgement progress. Version 4.2.2 also confirms Stop by polling the device status until both recording and offline-capture flags are clear. The web app does not finalize the session if the device cannot confirm that it has stopped.

### Stop and disconnect behaviour

Stop is confirmed by the device, not inferred from a successful BLE write. The web app polls the device's readable status until both recording and offline-archive capture are inactive for the same session. If the device does not confirm within six seconds, the app keeps the session open and asks the wearer to remain connected and retry. After a successful Stop, disconnecting should be logged as an idle disconnect; disconnecting during an active session should be logged as continued offline recording. See [hardware and firmware notes](docs/research/HARDWARE_AND_FIRMWARE.md) for the expected Serial Monitor messages and failure handling.

The BLE contract is described in [BLE protocol v1](docs/protocol/ble-protocol-v1.md). It defines:

- PPG notifications containing one or two sample pairs, 18-bit RED and IR values and a monotonically increasing sample index.
- One IMU sample per 20-byte notification, timestamped in milliseconds from the ESP32 stream-start clock.
- An 8-byte PPG stream-sync notification that relates the first actual PPG FIFO sample to the IMU elapsed-time clock.
- One-byte START (`0x01`) and STOP (`0x02`) commands. Stop is confirmed by read-back of the device recording and offline-capture state before the phone session is finalized.
- Offline archive GET_NEXT and record-ID ACK commands, fragmented record frames and a 32-byte device status record. The phone ACKs only after its IndexedDB transaction has completed.

To build the firmware, open `firmware/PulseFrame_ESP32C3/PulseFrame_ESP32C3.ino` in Arduino IDE with the adjacent `partitions.csv` present. The custom layout reserves 1.75 MiB for the app and 2.125 MiB for the LittleFS archive, so the actual Arduino binary must fit the app partition. Install the libraries listed in [hardware and firmware notes](docs/research/HARDWARE_AND_FIRMWARE.md): SparkFun MAX3010x, NimBLE-Arduino 2.x, Adafruit MPU6050, Adafruit Unified Sensor and Adafruit BusIO.

## Signal processing and outputs

The implementation is browser-side JavaScript, primarily in [`docs/js/processor.js`](docs/js/processor.js), [`docs/js/contact-monitor.js`](docs/js/contact-monitor.js), and [`docs/js/motion.js`](docs/js/motion.js).

- **Pulse rate:** filtered PPG pulse candidates are evaluated by multiple beat-detection paths and combined with quality and agreement checks. Low-quality windows are not presented as reportable pulse estimates.
- **Optical contact:** a rolling contact monitor detects warm-up, likely contact loss, weak-channel conditions and recovery. Contact and signal-quality states help explain why an estimate may be unavailable.
- **Breathing rate:** three beat-synchronous PPG-derived surrogates (RIAV, RIIV and RIFV) are analysed for respiratory-frequency modulation. The displayed value is exploratory, not an independently validated respiration measurement.
- **Movement:** IMU acceleration and angular-rate features feed a five-second session-specific stationary baseline and a four-second rolling classifier. Labels include still, light movement, moving and walking-like. These are engineering heuristics, not validated activity recognition.
- **SpO₂:** the research code contains signal-quality gating experiments, but no calibrated SpO₂ percentage is exposed by the app. A RED/IR ratio alone is not an oxygen-saturation measurement.

See [signal processing](docs/research/SIGNAL_PROCESSING.md) and [limitations](docs/research/LIMITATIONS_AND_ETHICS.md) for methodological detail.

## Experimental results

The current M3.0.4 motion processor was replayed over four short nose-mounted sessions from one wearer: stationary rest, gentle head movement, walking, and recovery. The results support a student-project feasibility demonstration, not a general performance claim.

### Motion-state distribution

![M3.0.4 motion-state distribution across four nose-mounted sessions](analysis/figures/phase3_m3_0_4_motion_states.png)

The rest and recovery sessions were predominantly classified as stationary; the walking session was predominantly walking-like; and the gentle-head-movement session was predominantly general motion. Baseline calibration was rejected when a session began with active movement.

### Data loss and timestamp association

![PPG and IMU sample loss, association coverage and timing residuals](analysis/figures/phase3_m3_0_4_data_quality.png)

Across these four sessions, PPG sample loss was approximately 1.15–5.01%, estimated IMU loss was 0.95–4.66%, and 99.56–99.98% of PPG samples were associated with an IMU feature. The 95th-percentile absolute timing residual was 16–20 ms; occasional maximum residuals reached 60–64 ms near data gaps. This is adequate only for coarse motion/PPG correlation, not pulse-transit-time measurement.

### Stationary-baseline gate

![Acceleration and gyroscope calibration gates across four sessions](analysis/figures/phase3_m3_0_4_calibration_gate.png)

The prototype accepts a five-second stationary baseline only when acceleration p90, gyroscope p90 and their block-to-block MAD values meet the project-specific thresholds. The thresholds are implementation settings for this prototype, not population norms.

### Earlier timing-association comparison

### Earlier paired-trial replay (M3.0.3)

The earlier M3.0.3 replay covered eight paired trials across finger and nose placements. These plots document the prior classifier iteration and should not be confused with the four nose-mounted M3.0.4 results above.

![M3.0.3 motion-state distributions across eight anonymized trials](analysis/phase3_m3_0_3/motion_state_distribution_m3_0_3.png)

![M3.0.3 motion features by condition and sensor placement](analysis/phase3_m3_0_3/motion_features_by_condition_m3_0_3.png)

![M3.0.3 session-adaptive thresholds across anonymized trials](analysis/phase3_m3_0_3/baseline_thresholds_m3_0_3.png)

### Timestamp association comparison

![Earlier M3.0.3 timing association comparison](analysis/figures/alignment_delta_comparison_m3_0_3.png)

This comparison motivated deferring PPG/IMU association until a future IMU timestamp is available. It is supporting engineering evidence from the M3.0.3 iteration and is separate from the four M3.0.4 nose-mounted replay above.

The machine-readable, de-identified trial summary is in [`analysis/phase3_m3_0_4_summary.csv`](analysis/phase3_m3_0_4_summary.csv). The full assessment is in [Experimental evaluation](docs/research/EXPERIMENTAL_EVALUATION.md). Individual raw PPG recordings and original session filenames are intentionally not distributed; the repository contains only trial-labelled engineering summaries and derived plots.

## Data management

The phone stores session metadata, derived metric windows, motion summaries and raw PPG/IMU sample chunks in IndexedDB. Default raw-sample retention is seven days (3, 7, 14 or 30 days selectable). Compact waveform blocks are retained for up to 30 days; detailed metric windows are retained for 90 days and then rolled into daily aggregates. Device minute/hour/day summaries older than 365 days are folded into phone-side daily signal aggregates when their sample interval is unique; overlapping summary statistics are excluded to prevent double counting. The aggregate update and source-chunk deletion are performed in one IndexedDB transaction. Versioned JSON backup/restore uses schema v3 and accepts v1, v2 and legacy exports.

The ESP32 keeps 5 minutes of raw 100 Hz PPG/25 Hz IMU blocks, 30 minutes of 25 Hz PPG/5 Hz IMU blocks, then progressively coarser minute, hour and session-relative day signal/motion summaries. Its 2.125 MiB LittleFS partition contains fixed-size rings plus a daily-compaction staging slot. The medium tier preserves averaged waveform samples; the summary tiers preserve signal distribution statistics and motion RMS, not heartbeats or clinical metrics. The 5,000-slot daily tier is finite and eventually overwrites its oldest unpinned entries, reporting overflow; its nominal 13.7-year equivalent assumes one bucket-producing session per day, and it is not calendar-aligned.

The browser requests archive records and validates CRC32 before atomically committing each record and session metadata to IndexedDB. It sends the device ACK only after the transaction completes and waits for an explicit matching ACK confirmation before requesting the next record. The firmware pins the in-flight record against compaction and uses separate transmit/capture buffers, so concurrent capture cannot overwrite a record being sent. If power is lost, the current uncommitted RAM block (up to about 10 seconds) may be lost; committed LittleFS records remain eligible for recovery. See [data management](docs/research/DATA_MANAGEMENT.md) and the [archive BLE protocol](docs/protocol/ble-protocol-v1.md) for the implementation and limitations.

## Tests and reproducibility

Requires Node.js 18 or newer.

```bash
npm test
node --check docs/js/app.js
node --check docs/js/ble.js
node --check docs/js/processor.js
node --check docs/js/motion.js
node analysis/phase3_m3_0_4_replay.mjs <folder-with-session-imu-csv-files> analysis-output/phase3_m3_0_4_replay.csv
```

The automated tests cover BLE packet decoding, PPG processor outputs and guards, session summaries and continuity, optical-contact logic, motion calibration/classification, deferred timestamp association, firmware/BLE static contracts, backup/retention validation, archive frame/CRC decoding, exact original PPG/IMU sample accounting, and duplicate/overlapping archive imports. The `OfflineArchive.h` archive component was compiled with `g++ -std=c++17 -Wall -Wextra -Werror` against local Arduino/LittleFS/Preferences shims and exercised through raw-to-medium-to-minute compaction; the `.ino` sketch has not been built with Arduino-ESP32, and no physical XIAO/Android acceptance test is claimed for this release.

See [analysis workflow notes](analysis/README.md) for the anonymized replay-file conventions. The optional Python respiratory-analysis script uses NumPy, pandas, SciPy and Matplotlib. Install its dependencies with `python -m pip install -r requirements-analysis.txt`; run `python analysis/scripts/analyze_breathing_trials.py --help` for its input format. It requires a recording CSV and a matching processor-summary JSON supplied by the researcher; no personal recording data is included here.

## Repository map

```text
firmware/PulseFrame_ESP32C3/   Arduino firmware, LittleFS archive and custom partition table
docs/                          Web application and project documentation
   js/                         BLE, live processing, archive import, retention and UI logic
   protocol/                   Live stream and offline archive GATT specification
   research/                   Architecture, methods, evaluation and limitations
   hardware/                   Wiring notes
 analysis/                     Replay scripts, de-identified results and figures
 requirements-analysis.txt     Optional Python analysis dependencies
 tests/                        Node-based unit and static contract tests
 .github/workflows/            GitHub Pages deployment and automated tests
```

## References

- Elgendi, M. (2013). *On the Analysis of Fingertip Photoplethysmogram Signals*. [Current Cardiology Reviews](https://doi.org/10.2174/1573403X11309020006).
- Charlton, P. H. et al. (2022). *Detecting Beats in the Photoplethysmogram: Benchmarking Open-Source Algorithms*. [Physiological Measurement](https://doi.org/10.1088/1361-6579/ac826d).
- Charlton, P. H. et al. (2024). *pyPPG: A Python Toolbox for Comprehensive Photoplethysmography Signal Analysis*. [Physiological Measurement](https://doi.org/10.1088/1361-6579/ad33a2).
- Karlen, W. et al. (2013). *Multiparameter Respiratory Rate Estimation from the Photoplethysmogram*. [IEEE Transactions on Biomedical Engineering](https://doi.org/10.1109/TBME.2013.2246160).
- Tamura, T. et al. (2014). *Current progress of photoplethysmography and SpO₂ for health monitoring*. [Biomedical Engineering Letters](https://doi.org/10.1007/s13534-014-0123-1).
- Analog Devices. [MAX30102 product documentation](https://www.analog.com/en/products/max30102.html).
- Seeed Studio. [XIAO ESP32C3 documentation](https://wiki.seeedstudio.com/XIAO_ESP32C3_Getting_Started/).
- Espressif. [Arduino-ESP32 custom partition tables](https://docs.espressif.com/projects/arduino-esp32/en/latest/tutorials/partition_table.html).
- Espressif. [ESP-IDF filesystem considerations](https://docs.espressif.com/projects/esp-idf/en/latest/esp32/api-guides/file-system-considerations.html).
- MDN. [Storage quotas and eviction criteria](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria).

## License

The source code is distributed under the MIT License. See [LICENSE](LICENSE).
