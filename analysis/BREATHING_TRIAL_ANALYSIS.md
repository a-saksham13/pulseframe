# Exploratory comparison: finger_9 and finger_10

## Question

Does the PPG recorded during the intentionally controlled deep-breathing trial show a more coherent respiratory modulation than the recording made without paying attention to breathing?

## Files and integrity

| Recording | User-described condition | Duration | Samples | Nominal rate | Missing sample indices |
|---|---|---:|---:|---:|---:|
| `pulseframe_finger_9.csv` | Breathing not controlled / natural | 61.07 s | 6,108 | 100 Hz | 0 |
| `pulseframe_finger_10.csv` | Intentionally controlled deep breathing | 76.17 s | 7,618 | 100 Hz | 0 |

Both files contain continuous sample indices and RED + IR channels.

## Browser processor's full-recording results

The M2.5.3 `analyzePpgWindow(..., includeRespiration=true)` implementation was run over each complete recording. The respiratory branch derives three beat-synchronous PPG features:

- **RIAV:** respiratory-induced amplitude variation, based on per-pulse relative amplitude.
- **RIIV:** respiratory-induced intensity variation, based on the slowly changing optical baseline estimated at the pulse landmarks.
- **RIFV:** respiratory-induced frequency variation, based on pulse interval / instantaneous pulse frequency.

Each feature is resampled at 4 Hz, detrended, filtered in 0.10–0.60 Hz, and assessed for a dominant spectral component. The concentration score indicates how concentrated the estimated feature power is around its dominant peak under this implementation. It is not a physiological confidence probability.

| Feature | finger_9 candidate | Concentration | Status | finger_10 candidate | Concentration | Status |
|---|---:|---:|---|---:|---:|---|
| RIAV | 13.1 breaths/min | 0.160 | Weak peak | 11.0 breaths/min | 0.585 | Research estimate |
| RIIV | 10.0 breaths/min | 0.257 | Research estimate | 11.0 breaths/min | 0.601 | Research estimate |
| RIFV | 11.0 breaths/min | 0.135 | Weak peak | 11.0 breaths/min | 0.671 | Research estimate |

- finger_9: **no multi-method respiratory consensus**; only RIIV crosses the current concentration threshold.
- finger_10: **three-method exploratory consensus at 11.0 breaths/min**; all three surrogates have a dominant component at the same frequency.

## Live rolling-window behaviour

The browser's streaming processor uses a rolling history, not the complete CSV as one batch. In a replay of the samples through `PpgProcessor`:

- finger_9's final live window did not produce respiratory consensus. Earlier windows sometimes showed temporary agreement, but the candidate frequency and method agreement changed.
- finger_10 showed three-method agreement through much of the 40–68 s period, with candidates around 10.8–11.2 breaths/min. Its final rolling window produced approximately 10.1 breaths/min with all three methods agreeing.

This explains why a final live value can differ from the full-recording batch estimate: the two calculations use different time windows and different spectral averages. They should not be expected to be identical.

## Interpretation

The controlled-deep-breathing recording shows a much stronger and more coherent respiratory-frequency component in all three PPG-derived surrogates than the uncontrolled-breathing recording. This is encouraging evidence that the current pipeline can detect breathing-related modulation in a deliberately controlled trial.

However, the data does **not** establish respiratory-rate accuracy:

1. No independent respiratory belt, capnography or manually counted breath timing was recorded.
2. The exact number/timing of the controlled breaths was not logged.
3. The comparison contains one recording per condition, with different durations.
4. Low-frequency PPG changes can also arise from motion, sensor pressure, contact changes, vasomotor effects and baseline drift.
5. The processor's spectral concentration and consensus rules are experimental heuristics, not calibrated confidence estimates.

Therefore, the defensible conclusion is: **finger_10 has a clearer multi-feature respiratory modulation around 11 breaths/min in this recording; this is a promising proof-of-concept, not a validated respiratory-rate measurement.**

## Heart-rate outputs

| Recording | Full-record candidate HR | HR quality label | Experimental SQI | Event agreement |
|---|---:|---|---:|---:|
| finger_9 | 82.2 BPM | GOOD | 0.861 | 0.992 |
| finger_10 | 93.8 BPM | GOOD | 0.879 | 0.980 |

These are algorithm outputs only. There was no simultaneous reference HR measurement for these two recordings, so the difference cannot be attributed to breathing or interpreted as an actual change in heart rate.

## Plots

- `plots/breathing_condition_comparison.png` — normalized RIAV/RIIV/RIFV time series and spectra side by side.
- `plots/finger_9_respiratory_analysis.png` — uncontrolled-breathing recording diagnostics.
- `plots/finger_10_respiratory_analysis.png` — controlled-deep-breathing recording diagnostics.
- `breathing_trial_summary.csv` — machine-readable summary.

## Suggested next respiratory validation experiment

For a future trial, log the breathing protocol and record breath timing independently (for example, an observer's timestamped count or a respiratory belt if available). Use at least 90–120 seconds per condition, repeat each condition at least three times, keep posture and sensor contact stable, and compare PPG estimates with the reference rate. Do not use breath-holding or oxygen-deprivation procedures.
