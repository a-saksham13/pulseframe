# M2.5.4 release notes

## Go/no-go decision

**GO for M2.5.4.** The two new recordings are technically usable (continuous sample indices, no observed missing samples), and the controlled-deep-breathing trial shows a much clearer multi-feature respiratory modulation than the non-controlled trial. This justifies the dashboard/session-capture refinement and continued exploratory respiratory work. It does **not** justify labelling respiratory rate as validated.

## Breathing comparison

- `finger_9` (breathing not controlled): full-record offline HR candidate 82.2 BPM, GOOD experimental quality label, 0.861 experimental SQI, 0.992 detector event agreement. Respiratory status: `single_method_only_no_consensus`. RIAV candidate 13.1/min (concentration 0.160, weak), RIIV 10.0/min (0.257, single research estimate), RIFV 11.0/min (0.135, weak).
- `finger_10` (intentionally controlled deep breathing): full-record offline HR candidate 93.8 BPM, GOOD experimental quality label, 0.879 experimental SQI, 0.980 detector event agreement. RIAV, RIIV and RIFV all identify approximately 11.0/min, with concentrations 0.585, 0.601 and 0.671; the processor returns an exploratory three-feature consensus.

The streaming processor uses rolling windows, so its final displayed values are not identical to full-record batch analysis. On replay, the final live respiratory status was no consensus for `finger_9`, and approximately 10.1/min with three-method consensus for `finger_10`.

The different durations, lack of independent breath timing and possible low-frequency motion/contact effects prevent an accuracy claim. The HR candidates also differ between recordings, but no simultaneous reference HR was collected; do not attribute the difference to breathing.

## M2.5.4 dashboard changes

- Session protocol tags and free-text notes.
- Sample-by-sample gap and duplicate/stale sample accounting.
- Processor reset at discontinuities, preserving raw samples.
- Passed the absolute sample index into the streaming processor to keep the respiratory re-analysis cadence working after the 60-second history buffer fills.
- End-of-session HR/quality/data-integrity summary.
- Session metadata JSON export.
- HR timeline in session details.
- Analytics for reportable HR-window coverage and sample integrity.

## Compatibility

BLE UUIDs, packet protocol v1, ESP32 firmware, IndexedDB database name and database schema are unchanged. Existing recordings stored under the same website origin remain available. The new service-worker cache key is `pulseframe-static-v4-m2-5-4`.
