# Deploy PulseFrame M3.0.1 website fix

**No ESP32 firmware reflash is required.** Keep the working M3.0.0 Arduino firmware.

1. Download and extract `pulseframe_m3_0_1_web.zip`.
2. In your existing GitHub repository, replace the `docs/` folder with the supplied `docs/` folder.
3. Replace `.github/workflows/pages.yml` with the supplied workflow file (or keep the existing identical file).
4. Commit and push to `main`.
5. Wait for the GitHub Pages Actions deployment to complete.
6. On Android Chrome, open the existing PulseFrame HTTPS URL and reload it. The service-worker cache is now `pulseframe-static-v9-m3-0-1`.
7. Connect to PulseFrame and make a 30-second recording while the glasses rest on a desk.
8. Confirm that the IMU sample counter increases (approximately 750 samples at 25 Hz), the motion chart becomes populated after its 2-second warm-up, and the saved session exports a non-empty IMU CSV.

The BLE service UUIDs, PPG packet, IMU packet, firmware and IndexedDB schema are unchanged.
