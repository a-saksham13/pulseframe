# M2.5.5 optical-contact and RED/IR ratio gating

## Purpose

Reflective PPG requires stable optical coupling between the sensor and skin. A sensor removed from the skin can produce low values on both channels while sample indices and BLE transport remain perfectly continuous. M2.5.5 therefore treats optical-contact validity separately from transport/sample-index integrity.

## Contact states

| State | HR path | RED/IR ratio path | Meaning |
|---|---|---|---|
| `WARMING_UP` | blocked | blocked | Initial baseline not established |
| `GOOD` | allowed | eligible for further checks | Both optical returns stable |
| `CONTACT_SUSPECT` | blocked | blocked | Both channels dipped; waiting for confirmation |
| `CONTACT_LOST` | blocked | blocked | Sustained simultaneous low return |
| `RED_CHANNEL_SUSPECT` | allowed from IR | blocked | Short RED-only dip being confirmed |
| `RED_CHANNEL_WEAK` | allowed from IR | blocked | Persistent RED-only weak return |
| `IR_CHANNEL_SUSPECT` | blocked | blocked | Short IR-only dip being confirmed |
| `IR_CHANNEL_WEAK` | blocked | blocked | Persistent IR-only weak return |
| `DATA_INVALID` | blocked | blocked | Non-finite or negative sensor value |

The current default settings at 100 Hz are:

- Initial baseline: 2 seconds.
- Absolute optical floor: 5,000 ADC counts.
- Relative low-return threshold: 20% of the initial channel baseline.
- Sustained weak/loss confirmation: 250 ms.
- Re-contact confirmation after full contact loss: 1 second.
- Single-channel recovery confirmation: 200 ms.
- Transient both-channel suspect recovery: 100 ms.

These values are provisional and specific to the current MAX30102 breakout, gain configuration, mounting and tested sites. They are not medically validated thresholds.

## RED/IR ratio quality gates

An uncalibrated ratio-of-ratios is exposed only if all of these engineering checks pass:

1. Contact state is `GOOD`.
2. Both raw channel medians exceed the current optical DC floor.
3. No more than 2% of samples in either channel fall below `max(5000, 0.20 × channel median)`.
4. Robust relative DC MAD for both channels is at most 15%.
5. ADC clipping fraction in each channel is at most 0.1%.
6. Flat/stale sample fraction in each channel is at most 10%.
7. RED/IR beat-event F1 concordance is at least 0.60, with at least five matched events.
8. At least five beat-level ratio values survive broad plausibility checks.
9. At least 70% of candidate beat ratios survive robust outlier rejection.
10. Median-scaled ratio MAD divided by the median ratio is at most 0.25.

These are conservative, provisional engineering gates for deciding whether the signal window is suitable for exploratory ratio analysis. They are not pulse-oximeter standards or clinical acceptance criteria.

## Why contact checks are separate from sample-index checks

A recording can have zero missing or duplicate sample indices while the optical sensor is physically detached. M2.5.5 therefore tracks:

- received samples;
- missing sample indices;
- duplicate/stale sample indices;
- invalid sample-index records;
- optical contact-loss events;
- RED-only weak intervals;
- IR-only weak intervals;
- samples excluded from HR;
- samples excluded from RED/IR ratio calculation.

## SpO2 limitation

The RED/IR ratio-of-ratios is an intermediate optical quantity. No `R → SpO2` calibration is present in PulseFrame. The UI and export keep `spo2Percent` null. A quality-eligible R value must not be represented as oxygen saturation.
