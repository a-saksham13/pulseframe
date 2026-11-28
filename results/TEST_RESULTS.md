# M2.5.3 test results

Run date: 2026-11-28

## Automated JavaScript suite

Command:

```bash
npm test
```

Result: PASS.

Coverage:

- BLE protocol-v1 packet decoding.
- 0.5–4 Hz HR and 0.5–8 Hz morphology filter branches.
- Synthetic 72 BPM pulse-rate estimation with baseline drift.
- Three-detector full-consensus behavior on the synthetic HR signal.
- IR AC/DC proxy and RED/IR R ratio calculation.
- Guard that prevents an uncalibrated R ratio from being converted to an SpO2 percentage.
- Synthetic 15 breaths/min respiratory modulation using RIAV/RIIV/RIFV consensus.
- Insufficient-window, non-finite data and unsupported sample-rate guards.

## Real-recording cross-language check

Compared M2.5.3 JavaScript against M2.5.2 Python on 11 matched 12-second windows. Detector HR, polarity, consensus status, AC/DC proxy and R ratio matched; maximum absolute SQI score difference was 0.00189. See `CROSS_LANGUAGE_PARITY.md`.

## Static validation

- JavaScript modules pass `node --check`.
- Every referenced local JS/CSS/manifest asset exists.
- Service-worker static asset list contains the dashboard modules and updated processor.
- HTML element IDs used by the app are present.

## Not tested in this environment

- Recompilation/reflashing of the ESP32 firmware (no firmware changes are required for M2.5.3).
- Live BLE operation on a physical Android phone after this website update.
- Long-duration storage reliability on the user's actual phone/browser.
- Physiological accuracy against ECG or a reference pulse oximeter.
