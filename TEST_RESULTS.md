# M2.5.5 test results

## Automated tests

Run:

```bash
npm test
```

Test groups:

- BLE packet decoder and browser PPG processor.
- Synthetic HR with baseline drift.
- Synthetic respiratory modulation.
- Long-stream respiratory refresh.
- RED/IR ratio quality gate and no-calibration guard.
- Sustained simultaneous optical collapse rejection.
- Session metadata, continuity and summary diagnostics.
- Contact baseline establishment, sustained loss, stable recovery, single-channel weakness and transient-dip debounce.

All test scripts pass in the release build.

## Static checks

```bash
node --check docs/js/app.js
node --check docs/js/processor.js
node --check docs/js/contact-monitor.js
```

All syntax checks pass.

## Replay validation against supplied recordings

| Recording | Contact result | Full-window HR | RED/IR ratio gate |
|---|---|---:|---|
| `pulseframe_finger_13.csv` | Contact loss detected at ~66.32 s; event begins at sample 6608 | Not reportable over the full recording | Blocked: optical contact instability |
| `pulseframe_finger_13.csv` first 60 s | GOOD | 100 BPM candidate | Eligible uncalibrated R only |
| `pulseframe_nose_14.csv` | GOOD throughout | 100 BPM candidate | Eligible uncalibrated R only |

The full finger file's low-return fraction is approximately 6.5% for each channel, exceeding the provisional 2% gate. The nose recording has no low-return samples in the replayed file.

These are software replays of user-provided data, not a clinical validation study.
