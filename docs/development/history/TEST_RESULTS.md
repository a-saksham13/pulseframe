# M2.5.5 test results

## Automated tests

Run:

```bash
npm test
```

Test groups:

- BLE packet decoder and browser PPG processor.
- Synthetic pulse signal with baseline drift.
- Synthetic respiratory modulation.
- Long-stream respiratory refresh.
- RED/IR ratio quality gate and no-calibration guard.
- Sustained simultaneous optical-collapse rejection.
- Session metadata, continuity and summary diagnostics.
- Contact baseline establishment, sustained loss, stable recovery, single-channel weakness and transient-dip debounce.

The automated tests passed for the archived M2.5.5 development build.

## Static checks

```bash
node --check docs/js/app.js
node --check docs/js/processor.js
node --check docs/js/contact-monitor.js
```

The syntax checks passed for that development build.

## Replay-validation scope

Software replay was used to check that sustained optical-return collapse is detected, unstable intervals are excluded from reportable pulse estimates, and RED/IR ratio eligibility is blocked when optical contact is unstable. Stable intervals were also used to confirm that the ratio-quality gate can admit an exploratory ratio when its signal checks pass.

The individual recordings, per-recording measurements and replay outputs used in that historical check are not included in this public repository. These tests are software validation, not a clinical study. An eligible RED/IR ratio is not a calibrated oxygen-saturation measurement.
