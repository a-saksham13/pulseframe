# Changelog

## M2.5.4 — Live validation and session-context dashboard

- Added recording-protocol labels (natural, controlled deep, paced, other) and optional notes.
- Persisted protocol and notes as session metadata.
- Added per-sample continuity checks, missing-sample counts, duplicate/stale sample counts and received packet counts.
- Reset live processing state when a sample-index gap is detected while preserving raw samples.
- Added end-of-session summary metrics: reportable HR-window coverage, median/mean candidate HR, candidate HR range, mean experimental SQI, full detector consensus coverage, respiratory consensus count and sample integrity.
- Improved session details with experiment context, sample-integrity metrics and candidate-HR timeline.
- Added per-session metadata JSON export alongside raw CSV export.
- Added dashboard analytics for HR-window coverage and sample integrity.
- Bumped the service-worker cache version to v4-m2-5-4.
- BLE UUIDs, packet format, ESP32 firmware and processing algorithm remain unchanged.
- Added exploratory analysis of the natural/uncontrolled-breathing and controlled-deep-breathing finger recordings supplied for this milestone.

## M2.5.3 — Browser processing integration

- Integrated detector ensemble, experimental quality indicators, ratio-of-ratios and respiratory research estimates in the browser.
- Retained BLE protocol v1 and local IndexedDB storage.
