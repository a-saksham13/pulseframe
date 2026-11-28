# M2.5.4 test results

Executed on the packaged release directory.

## Static checks

- `node --check docs/js/app.js`: PASS
- `node --check docs/js/processor.js`: PASS
- `node --check docs/js/session-validation.js`: PASS
- HTML ID audit: 56 unique IDs; no missing IDs referenced by `app.js`: PASS

## Automated tests

Command:

```bash
npm test
```

- Existing BLE packet / PPG processor regression suite: 22 assertions passed.
- New session validation suite: 15 assertions passed.
- Total: 37 assertions passed.

Coverage includes BLE packet decoding, HR/morphology filtering, synthetic HR and respiratory modulation, SpO2 calibration guard, invalid input guards, sample continuity, missing-sample gaps, duplicate/stale samples, protocol labels, session-summary calculations and long-stream respiratory refresh beyond 60 seconds.

## Not covered by automated tests

- Physical BLE transmission and MAX30102 acquisition on the user's exact board.
- Android Chrome rendering and IndexedDB behaviour on the user's phone.
- Battery life or thermal performance.
- Clinical accuracy of HR, respiratory rate, SpO2, SQI or perfusion-related outputs.

The user's M2.5.3 website was reported working. M2.5.4 requires a short on-device regression test after deployment.
