# PulseFrame BLE MVP

A first end-to-end BLE + browser prototype for the XIAO ESP32-C3 and MAX30102 smart-eyewear project.

## What is included

- **ESP32-C3 firmware**: reads the MAX30102 over I²C and exposes a BLE GATT service using NimBLE-Arduino.
- **Mobile-friendly web dashboard**: connects from Chrome on Android using Web Bluetooth.
- **Live waveform**: plots filtered AC components of the RED and IR channels.
- **Experimental pulse-rate estimate**: browser-side 8-second autocorrelation estimate. This is for engineering experiments only; it is not clinically validated.
- **Local recording**: stores raw RED/IR samples in IndexedDB on the phone.
- **History and export**: view previous sessions, export a session as CSV, or export a JSON backup.
- **PWA support**: the static dashboard can be installed to the phone's home screen and its static files are cached for offline loading after first visit.

## Hardware

- Seeed Studio XIAO ESP32-C3
- MAX30102 breakout board
- USB cable for initial bench testing

Keep the MPU6050 disconnected for this first BLE milestone. The current firmware uses the same sensor configuration as the earlier working PPG logger.

### Wiring

| XIAO ESP32-C3 | MAX30102 |
|---|---|
| 3V3 | VIN / VCC |
| GND | GND |
| D4 | SDA |
| D5 | SCL |

Power from USB during the first test. Do not connect the Li-Po charging module or battery for this milestone.

## 1. Arduino IDE setup

Install or confirm these items:

1. **ESP32 board package** by Espressif Systems.
2. Board selected: **XIAO ESP32C3**.
3. **SparkFun MAX3010x Pulse and Proximity Sensor Library**.
4. **NimBLE-Arduino 2.x** by h2zero.

Open:

`firmware/PulseFrame_ESP32C3/PulseFrame_ESP32C3.ino`

Select the XIAO ESP32C3 board and its COM port, then upload.

Open Serial Monitor at 115200 baud for startup diagnostics. Expected messages include:

```text
PulseFrame BLE MVP starting...
Initializing MAX30102...
Initializing BLE...
PulseFrame is advertising over BLE.
Connect from the PulseFrame web dashboard.
```

The board should advertise as **PulseFrame**.

### BLE protocol

The GATT UUIDs and binary packet format are documented in:

`docs/protocol/ble-protocol-v1.md`

The phone subscribes to the raw PPG notification characteristic before writing the start command.

## 2. Quick BLE hardware check (optional but recommended)

Install nRF Connect for Mobile on Android.

1. Scan for **PulseFrame**.
2. Connect.
3. Find the service UUID in the protocol document.
4. Enable notifications on the Raw PPG characteristic.
5. Write the byte `01` to the Control characteristic to start streaming.
6. You should see notifications beginning with bytes `50 01`.
7. Write the byte `02` to stop streaming.

Do not write the text characters `01` or `02`; write the single raw byte values `0x01` and `0x02`.

## 3. Host the website over HTTPS

Web Bluetooth requires a secure context. The easiest approach is GitHub Pages.

1. Create a GitHub repository, for example `pulseframe`.
2. Upload the contents of this project, keeping the `docs` folder at the repository root.
3. In GitHub, open **Settings → Pages**.
4. Under **Build and deployment**, select **Deploy from a branch**.
5. Select branch `main` and folder `/docs`.
6. Save and wait for GitHub Pages to publish the site.
7. Open the published `https://<username>.github.io/<repository>/` URL in **Chrome on Android**.

The project includes a GitHub Actions Pages workflow under `.github/workflows/pages.yml` as an alternative. Use either the branch `/docs` source or the Actions workflow, not both at once.

## 4. Use PulseFrame on Android

1. Turn on the XIAO and leave it powered by USB for the first test.
2. Open the HTTPS PulseFrame website in Chrome on Android.
3. Ensure Bluetooth is enabled. Allow Chrome's nearby-device/Bluetooth permission if Android asks.
4. Tap **Connect device**.
5. Select **PulseFrame** in the browser's device picker.
6. Wait until the dashboard says Connected.
7. Choose the sensor location.
8. Tap **Start recording**.
9. Keep the browser tab open in the foreground while recording.
10. Tap **Stop recording** when finished.

A session is saved locally in the browser's IndexedDB. Open **History** to review it. Open a session to export its raw RED/IR samples as CSV. **Analytics** summarizes the current browser's saved sessions. Use **Download all data (JSON)** for a backup.

### Important storage note

IndexedDB belongs to the website origin and browser profile. Clearing Chrome's site data, using Incognito, or changing the website origin can make the saved records unavailable. Export backups regularly. The web app does not upload your recordings to a cloud server.

## 5. Local desktop preview

You can inspect the interface on a desktop browser by serving the `docs` folder locally:

```bash
python -m http.server 8000 --directory docs
```

Open `http://localhost:8000` in Chrome. This is useful for checking the interface, but for the actual Android Web Bluetooth connection use the published HTTPS page. The desktop preview will not connect to an ESP32 unless the browser supports Web Bluetooth and the origin is considered secure.

## Current implementation limits

- One MAX30102 sensor, one BLE client and a nominal sample rate of 100 Hz.
- BLE packets contain two consecutive RED/IR sample pairs. The first sample index is included so the webpage can detect gaps.
- The current HR estimate uses a simple browser-side IIR band-pass (0.5–4 Hz) and an 8-second autocorrelation window. It is intentionally labelled **experimental** and should be compared against a reference pulse monitor before any accuracy claim.
- The periodicity score is a preliminary indicator, not a validated clinical signal-quality index.
- Raw samples are stored on the phone while the webpage remains open. Keep Chrome in the foreground during acquisition; mobile browsers may suspend background tabs.
- Timestamps are relative sample times inferred from the nominal 100 Hz sampling rate. This is adequate for the current live HR / placement experiments, but not a validated PTT timing system.
- No SpO₂ or BP measurement is implemented.
- PTT is not implemented. The current 100 Hz single-sensor setup is not sufficient for the synchronized multi-site timing work planned later.

## Troubleshooting

### The website says Web Bluetooth is unavailable

- Use Chrome on Android.
- Open the HTTPS GitHub Pages URL, not a `file://` URL or ordinary HTTP page.
- Ensure Bluetooth is enabled and Chrome has nearby-device permissions.

### PulseFrame does not appear in the device picker

- Check that the XIAO is powered and its serial startup log says BLE advertising started.
- Confirm the MAX30102 was detected during firmware startup.
- Toggle Bluetooth on the phone and refresh the page.
- If the board was previously connected to another BLE client, disconnect that client and scan again.

### Device connects but no waveform appears

- Confirm that the page says Connected.
- Start a recording; the firmware only streams after the phone writes the start command.
- Check that the raw characteristic notifications are enabled by the browser (handled automatically by the Connect action).
- Keep the sensor and wires stable; check the Phase 1 I²C wiring.

### Missing samples are reported

- Keep the phone near the XIAO.
- Keep Chrome in the foreground and the screen awake during the trial.
- Try a shorter recording first.
- Do not add a second BLE application connected to the device at the same time.

## Safety and intended use

PulseFrame is an educational engineering prototype. It is not a medical device and must not be used to diagnose, monitor, or make treatment decisions. Heart-rate values and signal-quality scores are experimental estimates only.
