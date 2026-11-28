# Deploy PulseFrame M3.0.3

M3.0.3 changes both firmware and website. Reflash the XIAO and deploy the matching website. Existing IndexedDB history remains compatible; database name/schema are unchanged.

## 1. Firmware

1. Keep MAX30102 and GY-521 wired to 3V3, GND, D4/SDA and D5/SCL.
2. Confirm SparkFun MAX3010x, NimBLE-Arduino 2.x, Adafruit MPU6050, Adafruit Unified Sensor and Adafruit BusIO libraries are installed.
3. Open `firmware/PulseFrame_ESP32C3/PulseFrame_ESP32C3.ino`.
4. Select `XIAO_ESP32C3` and the correct COM port.
5. Verify and Upload.
6. Open Serial Monitor at 115200 baud and confirm `PulseFrame M3.0.3 starting...`, MAX30102 initialized, MPU6050 initialized and BLE advertising.

No wiring changes are required. Do not connect the sensor modules to 5 V.

## 2. Website

1. Replace the files in the existing GitHub repository with this release, preserving `.github/workflows/pages.yml`.
2. Ensure GitHub Pages uses GitHub Actions.
3. Push to `main` and wait for the Pages workflow.
4. Open the existing HTTPS URL in Chrome on Android and reload.
5. The service-worker cache name is `pulseframe-static-v11-m3-0-3`.

A website-only patch can be deployed by replacing `docs/` and retaining the existing Pages workflow.

## 3. First physical test

Start recording while still. Keep the glasses/head still for the first five seconds to allow baseline calibration. Let the four-second feature window warm up before beginning any activity. Record 30–60 seconds stationary.

Inspect the session JSON and CSV exports for:

- baseline status and thresholds;
- `firmware_shared_stream_clock_v1` sync status;
- alignment coverage;
- mean/max association age;
- `MATCHED` / `NO_NEARBY_IMU` / `NOT_AVAILABLE` status counts;
- IMU missing/duplicate/invalid sample counts;
- PPG/IMU sample counts.

Then test gentle head movement and walking, always beginning each session with five stationary seconds.

## 4. If calibration rejects

The initial five seconds may have included movement or a frame adjustment. Start a new session, keep still during those five seconds and try again. A rejected session uses the global fallback and is explicitly labelled.

## 5. Rollback

If M3.0.3 fails on the physical board, the previous M3.0.2 firmware and website package can be restored together. Do not mix M3.0.2 firmware with M3.0.3 website if you need the new deferred association behaviour; although the BLE protocol is compatible, the old firmware does not include the M3.0.3 FIFO stop-drain improvement.
