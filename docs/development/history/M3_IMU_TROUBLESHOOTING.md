# PulseFrame M3 IMU troubleshooting

## Symptom

- Serial Monitor says MPU6050 initialized.
- Serial Monitor reports a non-zero number of IMU samples at stop.
- PulseFrame says IMU READY, but the recorded IMU sample count remains zero.
- Motion chart remains empty and IMU CSV contains only headers.

## Root cause in M3.0.0

M3.0.0 BLE protocol sends one IMU sample per 20-byte notification. The browser decoder returns a single sample object, while the recording function expects `packet.samples` to be iterable. This throws before storage. M3.0.1 fixes this shape mismatch.

## Update procedure

1. Download/extract PulseFrame M3.0.1.
2. Replace the files in the GitHub Pages repository, including `docs/` and `.github/workflows/pages.yml`.
3. Keep GitHub Pages deploying from GitHub Actions.
4. Push to `main` and wait for the Pages workflow to finish.
5. Open the site in Chrome on Android and perform a hard reload. The M3.0.1 service-worker cache is `pulseframe-static-v9-m3-0-1`.
6. Connect to PulseFrame and start a 30-second stationary recording.
7. Confirm the IMU sample count increases to roughly 750 and the motion state leaves WARMING UP after about 2 seconds.
8. Stop recording, open the saved session and export the IMU CSV. It should contain raw acceleration and gyroscope columns plus derived motion fields.

## Firmware

Do not reflash the ESP32 if it already runs the M3.0.0 firmware and reports both sensors initialized. M3.0.1 is a browser-side fix only. The firmware's serial `IMU samples` value counts the number of MPU readings passed to the notify call; it is not a browser-side confirmation that notifications were decoded and stored.

## If the count is still zero

The app should now display any IMU notification-handling error. Also check that the page shows the M3.0.1 code after reloading (new motion-chart empty text says “Waiting for IMU samples…”). If it still fails, provide the browser's on-screen recording note/error and the updated serial output. No rewiring is needed as the first diagnostic step.
