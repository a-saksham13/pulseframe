# Changelog

## M2.5.5
- Added debounced optical contact-loss and weak-channel monitoring.
- Added recovery hysteresis and per-sample HR/SpO2 validity tags.
- Added full-window low-return and DC-stability gates to the RED/IR ratio calculation.
- Added gate diagnostics to stored window metrics.
- Added invalid sample-index event logging.
- Expanded session history and sensor-location comparisons with contact, weak-channel, detector, ratio and invalid-sample statistics.
- Bumped service-worker cache to `pulseframe-static-v6-m2-5-5`.
- Preserved existing BLE protocol and IndexedDB schema.

## M2.5.4
- Added breathing protocol labels and session notes.
- Added sample continuity diagnostics and richer session summaries.
- Improved respiratory analysis refresh over long sessions.

## M2.5.3
- Integrated the Python-reference detector ensemble into the browser processor.
- Added browser-side HR and ratio-of-ratios research outputs.

## M2.5.2
- Added common-polarity detector benchmarking and beat-event consensus diagnostics.

## M2.5.1.2
- Added multi-parameter PPG research branches and detector comparisons.
