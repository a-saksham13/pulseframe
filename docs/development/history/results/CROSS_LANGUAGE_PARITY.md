# Cross-language parity check

The M2.5.3 browser processor was compared with the M2.5.2 Python reference implementation on centered 12-second windows from all 11 recordings in the supplied M2.5.2 example dataset.

| Check | Result |
|---|---|
| Windows compared | 11 / 11 |
| Selected polarity | Identical in all 11 |
| Detector consensus status | Identical in all 11 |
| Per-detector candidate HR | Identical in all 11 |
| Consensus candidate HR | Identical in all 11 |
| Selected IR AC/DC proxy | Identical to floating-point precision |
| RED/IR ratio-of-ratios | Identical to floating-point precision |
| Maximum absolute composite SQI difference | 0.00189 |

The small SQI difference arises from the JavaScript/Python pulse-template interpolation implementation. The browser code is an independent JavaScript adaptation of the reference methods, not a claim of bit-for-bit equivalence to SciPy or the original MSPTDfast MATLAB implementation.

This is an implementation-parity test on selected windows. It is **not** a clinical accuracy validation: no ECG-annotated heartbeat reference or calibrated medical measurement was available for these recordings.
