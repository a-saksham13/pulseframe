# References

The M2.5.4 application changes are primarily engineering changes to session metadata, acquisition integrity and validation reporting. The physiological algorithms remain those documented in M2.5.3 / M2.5.2.

1. Elgendi, M. (2013). *On the Analysis of Fingertip Photoplethysmogram Signals*. Current Cardiology Reviews. https://doi.org/10.2174/1573403X11309020006
2. Charlton, P. H. et al. (2022). *Detecting Beats in the Photoplethysmogram: Benchmarking Open-Source Algorithms*. Physiological Measurement. https://doi.org/10.1088/1361-6579/ac826d
3. Charlton, P. H. et al. (2024). *pyPPG: A Python Toolbox for Comprehensive Photoplethysmography Signal Analysis*. Physiological Measurement. https://doi.org/10.1088/1361-6579/ad33a2
4. Karlen, W. et al. (2013). *Multiparameter Respiratory Rate Estimation from the Photoplethysmogram*. IEEE Transactions on Biomedical Engineering. https://doi.org/10.1109/TBME.2013.2246160
5. Tamura, T. et al. (2014). *Current progress of photoplethysmography and SpO2 for health monitoring*. Biomedical Engineering Letters. https://doi.org/10.1007/s13534-014-0123-1
6. Analog Devices. *MAX30102 High-Sensitivity Pulse Oximeter and Heart-Rate Sensor for Wearable Health*. https://www.analog.com/en/products/max30102.html

These references provide algorithm and hardware background; they do not validate PulseFrame's specific reflective eyewear implementation.

## Phase 3 hardware and firmware references

- Seeed Studio, [Getting Started with XIAO ESP32C3](https://wiki.seeedstudio.com/XIAO_ESP32C3_Getting_Started/) — board pin map (D4/SDA, D5/SCL), I2C and power pins.
- Adafruit, [Adafruit MPU6050 library](https://github.com/adafruit/Adafruit_MPU6050) — Arduino library installation and dependencies.
- Adafruit, [MPU6050 library source](https://github.com/adafruit/Adafruit_MPU6050/blob/master/Adafruit_MPU6050.cpp) — `begin()`, `getEvent()` and sensor-unit conversion details.
- h2zero, [NimBLE-Arduino 1.x to 2.x migration guide](https://github.com/h2zero/NimBLE-Arduino/blob/master/docs/1.x_to2.x_migration_guide.md) — callback and notification API changes for NimBLE-Arduino 2.x.
