# Signal processing and derived outputs

This document describes the implementation as an experimental engineering pipeline. It does not establish clinical validity or measurement accuracy.

## PPG input and preprocessing

The browser receives RED and IR samples from the MAX30102 at a nominal 100 Hz. The PPG processor maintains a streaming buffer, applies the implemented filtering and pulse-analysis stages, and produces metric windows. Missing or duplicate sample indices are tracked. A sample-index gap resets the processing window rather than silently interpolating the missing raw samples.

## Pulse-rate estimate

Several pulse-event / beat-detection paths are applied to the filtered PPG. Their outputs are compared using the implementation's event agreement and signal-quality checks. A quality-qualified estimate is used for the live pulse display and history metrics; poor or incomplete windows are not treated as reportable pulse values.

The resulting value is a PPG-derived pulse-rate estimate. It has not been clinically validated on this eyewear mounting or compared against a reference monitor across a participant cohort.

## Optical contact and signal quality

`contact-monitor.js` tracks warm-up, dual-channel optical contact and weak-channel conditions. Contact transitions are represented in the saved session metadata. The contact monitor gates downstream metrics when the optical signal is insufficient; a RED-weak condition can preserve pulse-rate processing while blocking the experimental SpO₂ research branch, while an IR-weak condition blocks both pulse-rate and SpO₂ eligibility.

The app presents a compact quality/contact status rather than exposing internal thresholds and detector diagnostics to ordinary users.

## Respiratory modulation estimate

The processor derives three beat-synchronous PPG surrogates:

- RIAV — respiratory-induced amplitude variation.
- RIIV — respiratory-induced intensity variation.
- RIFV — respiratory-induced frequency variation.

The feature streams are resampled, detrended, filtered in the implementation's respiratory frequency band and assessed for a dominant spectral component. The app can display a consensus candidate rate when the implementation's rules are met. This is exploratory PPG-derived respiratory modulation; the algorithm does not know whether breathing is intentional, deep, paced or natural, and it does not classify breathing intent.

No independent respiratory belt, capnography or validated breath-timing reference is part of the current four-session motion experiment. The displayed value must not be treated as a validated respiratory-rate measurement.

## Motion-aware analysis

The MPU6050 is sampled at a nominal 25 Hz. A five-second session-specific stationary calibration uses five one-second blocks. The gate checks both p90 magnitude and block-to-block median absolute deviation (MAD):

| Calibration condition | Acceptance value |
|---|---:|
| Acceleration p90 | ≤ 20 mg |
| Gyroscope p90 | ≤ 2.2 °/s |
| Acceleration MAD | ≤ 3 mg |
| Gyroscope MAD | ≤ 0.25 °/s |

If the initial window is not sufficiently still, the calibration is rejected and the prototype fallback is used (20 mg acceleration dynamic RMS and 2.0 °/s gyroscope dynamic RMS). These values are project-specific implementation parameters, not population norms.

A four-second rolling feature window produces heuristic states: `STATIONARY`, `LOW_LEVEL_MOTION`, `GENERAL_MOTION` and `WALKING_LIKE`, with `CALIBRATING` and `WARMING_UP` used during initialization or after a reset. The state labels are not validated activity recognition. General motion does not identify a specific head gesture.

## SpO₂ and unsupported metrics

A RED/IR ratio is not itself a calibrated oxygen-saturation measurement. PulseFrame does not display an SpO₂ percentage in this release. No cuff-calibrated blood-pressure estimator is implemented. HRV, stress scores, calorie estimates and sleep staging are also not presented as product measurements.
