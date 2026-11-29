# M2.5.4 release notes

## Go/no-go decision

**GO for M2.5.4.** The additional recordings used during this development iteration were suitable for software replay, and the controlled-breathing example showed clearer multi-feature respiratory modulation than the comparison recording. This supported the dashboard/session-capture refinement and continued exploratory respiratory work. It did **not** establish respiratory-rate accuracy or validation.

## Breathing-analysis findings

The development replay compared one recording without a prescribed breathing pattern and one recording in which breathing was intentionally controlled. The first did not produce a multi-method respiratory consensus; the second produced an exploratory consensus across the RIAV, RIIV and RIFV signal-derived surrogates.

These observations are method-development evidence only. The recordings had different durations, lacked independent breath timing, and could be affected by low-frequency motion or contact changes. No reference respiratory instrument was used. Therefore, the results do not establish absolute respiratory-rate accuracy, distinguish natural from intentional breathing in ordinary use, or justify a validated respiratory output. Pulse-rate candidates from those recordings also lacked a simultaneous reference measurement.

Individual physiological recordings and per-recording numerical outputs are not included in this public repository.

## M2.5.4 dashboard changes

- Session protocol tags and free-text notes.
- Sample-by-sample gap and duplicate/stale sample accounting.
- Processor reset at discontinuities, preserving raw samples.
- Absolute sample index passed into the streaming processor to preserve respiratory re-analysis cadence after the 60-second history buffer fills.
- End-of-session pulse/quality/data-integrity summary.
- Session metadata JSON export.
- Pulse timeline in session details.
- Analytics for reportable pulse-window coverage and sample integrity.

## Compatibility

BLE UUIDs, packet protocol v1, ESP32 firmware, IndexedDB database name and database schema were unchanged. Existing recordings stored under the same website origin remained available. The service-worker cache key for that development release was `pulseframe-static-v4-m2-5-4`.
