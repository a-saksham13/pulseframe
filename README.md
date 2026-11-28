# PulseFrame M2.5.4 — Live validation and session-context dashboard

M2.5.4 builds on the M2.5.3 BLE + browser dashboard. It does **not** change the BLE packet protocol or ESP32 firmware. It adds experimental-session annotation, stronger sample continuity accounting, per-session validation summaries, and a more useful history/detail view.

## Features in this release

- Record each session's sensor location, breathing protocol and free-text notes.
- Protocol tags: natural breathing, controlled deep breathing, paced breathing, and other/not specified.
- Disable location/protocol/notes controls during recording so session metadata cannot silently change mid-session.
- Inspect sample indices one-by-one. Missing indices are counted and reset the processing window; duplicate/stale samples are counted and skipped.
- Store packet count, missing samples and duplicate/stale sample count in session metadata.
- Generate an end-of-session summary: median/mean candidate HR, HR range, reportable HR-window coverage, mean experimental SQI, detector-consensus coverage, respiratory consensus count, and sample-integrity percentage.
- Show protocol and notes in session details, plus stored waveform and candidate-HR timeline.
- Export a session's raw samples as CSV and session metadata/metrics as JSON.
- Analytics now include reportable HR-window coverage and sample-integrity percentage.
- Service-worker cache version bumped to M2.5.4.

## Hardware / firmware

Use the same XIAO ESP32-C3 + MAX30102 wiring and M2.5.3-compatible BLE firmware:

| XIAO ESP32-C3 | MAX30102 |
|---|---|
| 3V3 | VIN/VCC |
| GND | GND |
| D4 | SDA |
| D5 | SCL |

No firmware reflash is required when upgrading from M2.5.3 if the existing BLE firmware is working.

## Deploy website update

The GitHub Pages source remains the `docs/` directory, deployed with the included GitHub Actions workflow.

1. Extract this ZIP.
2. Replace the contents of your existing PulseFrame repository with the contents of this release, preserving folder structure.
3. Commit and push to the branch configured by `.github/workflows/pages.yml` (normally `main`).
4. Wait for the GitHub Pages workflow to finish.
5. Open the same HTTPS URL in Chrome on Android.
6. Reload the page. The service-worker cache name changed to `pulseframe-static-v4-m2-5-4`, which causes the old static cache to be replaced.

Existing IndexedDB session records are preserved. The database schema did not change; new metadata fields are added to newly created session records. Older sessions are still displayed, with missing protocol information shown as `Other / not specified`.

## Recording sessions

On the Live tab, select:

- **Sensor location** — nose, temple, ear, finger or other.
- **Recording protocol** — choose the breathing/activity condition that best describes the trial.
- **Session notes** — optional notes about posture, sensor placement, movement or experimental procedure.

Then connect, start recording and stop when finished. The protocol and notes are saved with the session. The session detail view reports missing/duplicate samples, candidate-HR window coverage and other engineering summaries.

### Interpreting validation summaries

- **Candidate HR** is an experimental PPG-derived estimate, not a clinical heart-rate measurement.
- **Reportable HR-window coverage** is the share of processor windows where the current quality/consensus gates allowed an HR value to be displayed. It is not a measure of clinical accuracy.
- **Sample integrity** is `received / (received + missing)`. Duplicate/stale samples are counted separately.
- **Experimental SQI** is an engineering heuristic and is not clinically validated.
- **Respiratory consensus windows** are research estimates only; they require external reference validation.
- **RED/IR ratio** is not SpO2. No calibrated SpO2 output is generated.

## Run tests locally

Requires Node.js 18+.

```powershell
npm test
```

The tests cover BLE packet decoding, signal-processing behaviour, synthetic HR/respiration cases, calibration guards, sample-index continuity and session-summary calculations.

## Included exploratory breathing analysis

`analysis/input/` contains the two recordings supplied for the breathing comparison. `analysis/analyze_breathing_trials.py` regenerates the respiratory-feature plots and CSV summary. This experiment is descriptive and does not validate respiratory-rate accuracy; the exact breath timing/rate was not independently recorded.

```powershell
py -m pip install numpy pandas scipy matplotlib
py analysis/analyze_breathing_trials.py
```

## Project status

- BLE transport: unchanged from M2.5.3.
- Live HR and research indicators: unchanged processing algorithm from M2.5.3.
- Session metadata, sample continuity and validation summaries: updated in M2.5.4.
- Physical Android regression test: must be performed after deploying this release; static checks and automated tests do not substitute for an on-device test.

Research prototype only. Not a medical device and not for diagnosis or treatment decisions.
