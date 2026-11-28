# PulseFrame M2.5.3 — Browser Processing Integration

PulseFrame is a research prototype for reflective PPG acquisition using a MAX30102 and Seeed XIAO ESP32-C3, with a BLE-connected web dashboard for Android Chrome.

M2.5.3 updates the browser-side signal processing to follow the M2.5.2 Python reference algorithm. The BLE protocol and ESP32 firmware are unchanged; **you do not need to reflash the XIAO for this release** if M2.5.2 BLE firmware is already working.

> Research prototype only. Pulse rate, SQI, AC/DC proxy and respiratory-rate outputs are experimental. The RED/IR ratio is not an SpO2 value. Nothing in PulseFrame is a clinical measurement or a substitute for a medical device.

## What's new in M2.5.3

- Replaced the previous browser autocorrelation HR estimator with a JavaScript adaptation of the M2.5.2 Python ensemble.
- Added the same 0.5–8 Hz morphology-preserving Butterworth branch used by the Python reference for beat detection.
- Added shared polarity selection across prominence, Elgendi ERMA and MSPTDfast v2-style detectors.
- Added detector HR consensus (5 BPM tolerance), pairwise beat-event concordance (150 ms tolerance), and a gate that suppresses HR when detector events disagree.
- Added a composite, explicitly unvalidated engineering SQI with data integrity, pulse-template correlation, detector agreement, interval regularity and pulsatility components.
- Added an IR AC/DC proxy, an uncalibrated RED/IR ratio-of-ratios research output, and a PPG-derived respiratory-rate research branch.
- Added the new outputs to live display, session metrics, historical session detail and analytics.
- Bumped the service-worker cache name so deployed clients fetch the new processor.

## Hardware compatibility

- Seeed Studio XIAO ESP32-C3
- MAX30102 breakout, wired to 3V3, GND, D4/SDA and D5/SCL
- Existing M2.5.2 BLE firmware and protocol v1
- Android phone using Chrome

The BLE service UUIDs and packet structure remain unchanged. The firmware sends two RED/IR sample pairs per notification (or one final sample), with a uint32 sample index and 18-bit unsigned RED/IR values.

## Deploy the website

1. Extract this project and push the repository to GitHub (use `main` as the default branch).
2. In GitHub, open **Settings → Pages** and set the publishing source to **GitHub Actions**.
3. Push the project to `main`. The included `.github/workflows/pages.yml` deploys the `docs/` folder automatically when it changes.
4. Open the generated HTTPS Pages URL in Chrome on Android.
5. Reload the page after deployment. If the old UI remains, close the installed PWA/tab and reopen it so the service worker can activate cache `pulseframe-static-v3-m2-5-3`.
6. Press **Connect device**, choose `PulseFrame`, and start a recording.

Web Bluetooth requires a secure context and explicit user permission. Keep the page in the foreground while recording; browsers may suspend background pages.

## Install and run the JavaScript tests

Node.js 18 or newer is recommended.

```bash
npm test
```

The tests cover:

- BLE v1 packet decoding.
- HR and morphology filter branches.
- Synthetic 72 BPM pulse-rate estimation with baseline drift.
- Synthetic 15 breaths/min respiratory modulation.
- Guard that prevents an uncalibrated R ratio from being converted to SpO2.
- Invalid input and unsupported sample-rate handling.

## Processing design

### Acquisition and windows

- Nominal sample rate: 100 Hz.
- Channels: raw RED and IR, stored unchanged in IndexedDB.
- HR analysis: trailing window up to 12 seconds, evaluated every 2 seconds after at least 8 seconds of data.
- Respiratory research analysis: trailing history up to 60 seconds, evaluated every 10 seconds after at least 30 seconds of data.
- A detected BLE sample-index gap resets the live processor window. Raw samples received before and after the gap remain saved in the session, and the gap is counted.

### HR detector pipeline

1. Apply a zero-phase 0.5–8 Hz Butterworth band-pass to a finite analysis window.
2. Run preliminary positive/negative polarity candidates for the adaptive prominence, Elgendi ERMA and MSPTDfast v2-style detectors.
3. Choose a common polarity by majority vote (score tie-break).
4. Run all three detectors with that common polarity.
5. Form the largest detector-HR cluster within 5 BPM.
6. Compare pulse event locations using one-to-one matching within 150 ms.
7. Only provide a candidate HR when at least two detectors agree and mean event concordance among agreeing detectors is at least 0.50; the composite SQI must also not be POOR.

The MSPTDfast v2-style implementation is an independent JavaScript adaptation, not a bit-for-bit port of the official MATLAB implementation. Filtered real-time estimates use finite rolling windows; therefore they need not equal the full-recording Python summary for the same recording. For matched 12-second windows from all 11 M2.5.2 example recordings, the JS and Python reference implementations matched candidate HR, detector polarity, consensus status, detector outputs, AC/DC proxy and R ratio; the maximum absolute SQI score difference was below 0.002. See `CROSS_LANGUAGE_PARITY.md`.

### Quality and additional research outputs

- The composite SQI is an engineering heuristic, not a validated clinical signal-quality standard.
- `IR AC/DC proxy` is a relative pulse-amplitude feature. It is deliberately not labelled as a clinical perfusion index.
- `R ratio` is the uncalibrated ratio-of-ratios, computed from red/IR AC/DC values. No SpO2 percentage is calculated or displayed.
- Respiratory rate is explored through RIAV, RIIV and RIFV. A result is displayed only when at least two accepted method candidates agree within 5 breaths/min. It remains a research estimate, not a validated respiratory measurement.

### Important limitations

- The current processor is configured for 100 Hz. Changing the ESP32 sampling rate requires updating the filter coefficients and tests.
- The current 100 Hz setting is intended for pulse-rate experiments, not precise PTT timing.
- The 0.5–8 Hz branch is used for beat detection and morphology; the 0.5–4 Hz branch is retained as a separate HR filter reference.
- No motion-artifact cancellation is implemented yet. The IMU integration is the next hardware milestone.
- No medical calibration is available for SpO2 or BP.
- No independently measured pulse/ECG reference is bundled with the current recordings. Algorithm agreement is not proof of physiological accuracy.

## Local storage

Raw sample chunks and derived metrics are saved to IndexedDB in the phone's browser. Session CSV export contains raw RED/IR readings; the full JSON backup includes session metadata and stored metric windows. Browser storage may be cleared by the user or operating system, so export periodic backups for important data.

## Project layout

```text
firmware/PulseFrame_ESP32C3/   Existing ESP32-C3 BLE firmware (unchanged)
docs/index.html               Mobile web dashboard
docs/css/style.css            Dashboard styles
docs/js/app.js                UI, recording and persistence
docs/js/ble.js                BLE GATT and protocol-v1 decoder
docs/js/processor.js          M2.5.3 browser-side PPG processing
docs/js/database.js           IndexedDB persistence
docs/js/charts.js             Canvas waveform/trend charts
docs/sw.js                    PWA service worker
```
