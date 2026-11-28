# References for PulseFrame M2.5.2

1. **Elgendi, M., Norton, I., Brearley, M., Abbott, D., & Schuurmans, D. (2013).** Systolic peak detection in acceleration photoplethysmograms measured from emergency responders in tropical conditions. *PLOS ONE*, 8(10), e76585. https://doi.org/10.1371/journal.pone.0076585
   - Reference for the event-related moving-average (ERMA) peak-detection structure. The project implementation is an adaptation.

2. **Charlton, P. H., et al. (2022).** Detecting beats in the photoplethysmogram: benchmarking open-source algorithms. *Physiological Measurement*, 43(8). https://doi.org/10.1088/1361-6579/ac826d
   - Comparative benchmark of open-source PPG beat detectors against ECG-derived annotations across multiple datasets and use cases. Published benchmark metrics are not claimed for PulseFrame recordings.

3. **Charlton, P. H., Argüello-Prada, E. J., Mant, J., & Kyriacou, P. A. (2025).** The MSPTDfast photoplethysmography beat detection algorithm: design, benchmarking, and open-source distribution. *Physiological Measurement*, 46(3). https://doi.org/10.1088/1361-6579/adb89e
   - Reference for the MSPTDfast v2 method description. The PulseFrame implementation is an independent Python port; equivalence with the MATLAB reference implementation has not been established.

4. **Goda, M. Á., Charlton, P. H., & Behar, J. A. (2024).** pyPPG: a Python toolbox for comprehensive photoplethysmography signal analysis. *Physiological Measurement*, 45(4), 045001. https://doi.org/10.1088/1361-6579/ad33a2
   - Reference for PPG preprocessing, pulse segmentation, fiducial points and waveform biomarkers.

5. **Karlen, W., Raman, S., Ansermino, J. M., & Dumont, G. A. (2013).** Multiparameter respiratory rate estimation from the photoplethysmogram. *IEEE Transactions on Biomedical Engineering*, 60(7), 1946–1953. https://doi.org/10.1109/TBME.2013.2246160
   - Basis for examining respiratory-induced amplitude, intensity and frequency variations (RIAV, RIIV, RIFV).

6. **Karlen, W., Raman, S., Ansermino, J. M., & Dumont, G. A. (2012).** Photoplethysmogram signal quality estimation using repeated Gaussian filters and cross-correlation. *IEEE Transactions on Biomedical Engineering*. https://doi.org/10.1109/TBME.2012.2213259
   - Reference for morphology/cross-correlation-based PPG signal quality assessment. PulseFrame uses a simpler template-correlation feature; it does not reproduce the full repeated-Gaussian-filter method.

7. **Analog Devices / Maxim Integrated.** MAX3010x EV Kits Recommended Configurations and Operating Profiles (User Guide UG6409). https://www.analog.com/media/en/technical-documentation/user-guides/max3010x-ev-kits-recommended-configurations-and-operating-profiles.pdf
   - Reference for RED/IR AC/DC ratio-of-ratios and the need for an empirical calibration curve. Its example calibration is not adopted for PulseFrame.

8. **Allen, J. (2007).** Photoplethysmography and its application in clinical physiological measurement. *Physiological Measurement*, 28(3), R1–R39. https://doi.org/10.1088/0967-3334/28/3/R01
   - General physiological and technical background for PPG.

9. **Tamura, T. (2019).** Current progress of photoplethysmography and SpO2 for health monitoring. *Biomedical Engineering Letters*, 9, 21–36. https://doi.org/10.1007/s13534-019-00097-w
   - Background on PPG and pulse oximetry.
