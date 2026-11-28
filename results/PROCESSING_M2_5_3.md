# PulseFrame M2.5.3 processing notes

## Live estimates

### HR

The browser uses the last 8–12 seconds of raw data. It filters the IR channel with the morphology-preserving 0.5–8 Hz branch, runs three beat detectors and enforces a shared polarity. Detector HR estimates are clustered within 5 BPM. Event locations are matched one-to-one within 150 ms. The displayed pulse-rate value is suppressed when fewer than two detectors agree, when the agreeing detectors have weak event-level concordance, or when the composite SQI is POOR.

The HR value is updated every 2 seconds after the window contains at least 8 seconds of data. At session start, the initial display remains blank/warming up.

### Composite quality indicator

The composite quality score combines:

- sample integrity (missing samples, zero/negative values, clipping and flat samples),
- median beat-template correlation,
- detector event agreement,
- interval regularity,
- pulsatile AC/DC proxy.

Labels are provisional thresholds: GOOD >= 0.75, FAIR >= 0.50, otherwise POOR. This is an unvalidated engineering heuristic; it is not equivalent to a validated clinical PPG SQI.

### IR AC/DC proxy

The proxy estimates a per-beat AC/DC ratio from the raw IR channel using trough-to-trough baseline interpolation and a selected pulse peak. The median is shown as a percentage. It is useful for within-device comparisons under similar settings; it is not labelled as a clinical perfusion index.

### RED/IR R ratio

The application estimates:

`R = (AC_RED / DC_RED) / (AC_IR / DC_IR)`

for valid pulse intervals and reports a robust median. It does not map `R` to an SpO2 percentage. A site- and device-specific calibration and independent validation are required before displaying saturation.

### Respiratory-rate research branch

The app derives RIAV, RIIV and RIFV from detected beats, interpolates those beat-level series to 4 Hz, detrends and band-passes them from 0.10 to 0.60 Hz. A spectral candidate is calculated for each method. A respiratory consensus candidate is shown only when at least two method estimates are accepted and agree within 5 breaths/min. Estimates are research-only.

The respiratory branch is first evaluated after 30 seconds and refreshed every 10 seconds, using up to 60 seconds of retained raw data. A longer recording may be needed to obtain 20 usable pulse features and a sufficiently long feature time series.

## Python/JavaScript parity check

M2.5.2 Python reference and M2.5.3 JavaScript processor were run on the same centered 12-second windows from all 11 supplied example recordings. In these matched windows:

- candidate HR, selected polarity, detector consensus status and per-detector HR agreed;
- selected-detector IR AC/DC proxy agreed to floating-point precision;
- median RED/IR R ratio agreed to floating-point precision;
- maximum absolute difference in the composite SQI score was < 0.002 (due to small template-interpolation differences).

This verifies that the browser port follows the reference implementation on the tested windows. It does not validate either algorithm against ECG or a clinical pulse reference.
