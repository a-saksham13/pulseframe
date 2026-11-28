# M3.0.1 test results

## Automated checks

- `npm test`: PASS
- `node --check docs/js/app.js`: PASS
- `node --check docs/js/ble.js`: PASS
- `node --check docs/js/motion.js`: PASS
- `node --check docs/js/charts.js`: PASS
- HTML duplicate-ID and local asset checks: PASS
- Service-worker asset existence checks: PASS

The five Node test files contain 126 assertion calls in total; all test suites completed successfully.

## New regression coverage

- A decoded 20-byte IMU v1 notification is a single sample object.
- The application normalizes that object to a one-sample iterable before processing.
- A future `{ samples: [...] }` batch envelope remains supported.
- Invalid or absent payloads normalize to an empty list.

## Root cause fixed

M3.0.0's `decodeImuPacket()` returned a single decoded object, while `processImuPacket()` attempted to iterate `packet.samples`. This caused a `TypeError` before the sample count was incremented or the sample was persisted. M3.0.1 normalizes both the current single-sample protocol and a future batch envelope.

## Hardware verification still required

Automated tests cannot deliver BLE notifications to the user's physical Android phone. After deploying M3.0.1, perform a 30-second stationary recording and confirm approximately 750 IMU samples, a populated motion graph and non-empty IMU CSV export. Exact counts may vary slightly with scheduling and BLE delivery.
