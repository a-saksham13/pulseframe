# Changelog

## M2.5.3 — Browser processing integration

- Replaced the browser autocorrelation-only estimator with the M2.5.2 Python-reference-inspired detector ensemble.
- Added common polarity selection, detector HR consensus, pairwise event concordance and HR gating.
- Added browser-side morphology (0.5–8 Hz) and HR-specific (0.5–4 Hz) zero-phase filter branches.
- Added provisional composite SQI and IR AC/DC proxy.
- Added uncalibrated RED/IR ratio-of-ratios without SpO2 conversion.
- Added RIAV/RIIV/RIFV respiratory-rate research estimates with method-consensus gating.
- Added the new indicators to live display, stored metrics, session details and analytics.
- Updated service-worker cache version.
- BLE packet protocol v1 and ESP32 firmware are unchanged.

## M2.5.0 / BLE MVP

- Existing BLE acquisition and browser dashboard retained.
