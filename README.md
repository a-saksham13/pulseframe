# PulseFrame — M2.5.5

Affordable smart-eyewear PPG research prototype using a Seeed XIAO ESP32-C3, MAX30102 and an Android Chrome web dashboard over BLE.

## M2.5.5 highlights

- Optical-contact monitor with debounced contact loss and single-channel weak-return states.
- HR and SpO2-ratio eligibility are tracked separately for every stored sample.
- RED/IR ratio-of-ratios has additional low-return, DC-stability, clipping, flatness, cross-channel beat and ratio-stability gates.
- `spo2Percent` remains null: no saturation calibration is included.
- Session history includes contact events, invalid sample counts, detector summaries, ratio-gate outcomes and location comparison.
- No ESP32 firmware or BLE protocol update is required from M2.5.4/M2.5.3.

## Hardware

- Seeed XIAO ESP32-C3
- MAX30102 module
- 3V3, GND, D4/SDA and D5/SCL wiring
- External antenna fitted to the XIAO ESP32-C3 for BLE testing

## Deploy the web dashboard

1. Replace the files in your existing GitHub repository with this release, keeping the directory structure.
2. Keep GitHub Pages configured to deploy from the existing GitHub Actions workflow.
3. Push the changes to the deployment branch.
4. Wait for the Pages workflow to complete.
5. Open the HTTPS site in Chrome on Android and reload it. The service-worker cache name has changed to `pulseframe-static-v6-m2-5-5`.
6. Connect to the existing `PulseFrame` BLE device. The BLE service UUIDs and packet format have not changed.

Existing IndexedDB sessions remain in the same database and object stores. New session details include additional diagnostic fields; older sessions without these fields remain viewable.

## Run automated tests

Requires Node.js 18+.

```bash
npm test
node --check docs/js/app.js
node --check docs/js/processor.js
node --check docs/js/contact-monitor.js
```

## Re-run contact monitor against CSVs

The CSV must contain `sample_index`, `red` and `ir` columns.

```bash
node analysis/replay_recordings.mjs path/to/finger.csv path/to/nose.csv
```

The script prints one JSON line per recording, including contact transitions and research ratio eligibility.

## Comparator and reference observations

The NoiseFit Endeavour Pro is documented by its manufacturer as supporting HR and SpO2. PulseFrame treats its readings as a secondary consumer-wearable comparator only, not a clinical reference or SpO2 calibration source. Manufacturer troubleshooting notes that fit, optical obstruction, sweat and temperature can affect readings. See `NOISEFIT_COMPARATOR.md`.

No external-reference observation entry screen has been added to PulseFrame, as requested. External comparator notes remain in the experiment documentation rather than the live app.

## Important limitations

- HR/SQI are experimental and not clinically validated.
- RED/IR ratio is not SpO2. No `R -> SpO2` calibration exists in this release.
- Respiratory-rate estimates are research outputs.
- Contact/ratio gates are provisional engineering thresholds for the current module and mounting conditions.
- The NoiseFit Endeavour Pro is a consumer comparator, not a clinical reference device.

See `M2_5_5_RELEASE_NOTES.md`, `QUALITY_GATING_M2_5_5.md`, `NOISEFIT_COMPARATOR.md` and `TEST_RESULTS.md`.
