# Deploy PulseFrame M3.0.4

M3.0.4 is a **website-only** update. Keep the existing M3.0.3 ESP32 firmware; do not reflash the board.

1. Extract the M3.0.4 project or website patch.
2. Replace the `docs/` directory in your existing GitHub repository with the supplied `docs/` directory.
3. Preserve `.github/workflows/pages.yml` (the included copy is compatible with the current Pages deployment).
4. Commit and push to `main`.
5. Wait for the GitHub Pages workflow to finish.
6. Reload PulseFrame in Android Chrome. The service-worker cache is bumped to `pulseframe-static-v13-m3-0-4`.
7. Connect to the same PulseFrame BLE device. Existing IndexedDB sessions remain available.

## Quick validation

Record 30 seconds while seated and stationary, keeping the glasses still for the first five seconds. Check that the session metadata reports `CALIBRATED`, the motion display settles to `STATIONARY`, and the exported PPG CSV contains motion fields. Then make one short gentle head movement and confirm that motion rises above baseline.

The BLE UUIDs, packet payloads and firmware remain unchanged. If the website loads stale code, reload once more after the Pages deployment and confirm the service worker has updated.
