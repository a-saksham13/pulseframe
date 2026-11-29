# Analysis and replay workflow

This directory contains the replay scripts, anonymized aggregate results and figures used in the PulseFrame engineering evaluation. Individual physiological recordings are intentionally excluded from the repository.

## M3.0.3 paired PPG/IMU replay

`phase3_m3_0_3/replay_m3_0_3.mjs` replays the motion processor against eight paired PPG/IMU trials. For local reproduction, prepare an input directory with these paired filenames:

```text
trial_A_imu.csv    trial_A_ppg.csv
trial_B_imu.csv    trial_B_ppg.csv
...
trial_H_imu.csv    trial_H_ppg.csv
```

The order is A–D for finger trials and E–H for nose trials; within each group the conditions are rest, gentle head movement, walking and recovery. Required IMU columns are `elapsed_ms`, `ax_mg`, `ay_mg`, `az_mg`, `gx_dps`, `gy_dps` and `gz_dps`. Required PPG columns include `relative_time_s` and `ppg_stream_offset_ms`. The script writes trial-labelled CSV and JSON summaries to the selected output directory.

```bash
node analysis/phase3_m3_0_3/replay_m3_0_3.mjs ./private-recordings ./analysis-output
```

## M3.0.4 motion replay

`phase3_m3_0_4_replay.mjs` reads paired `*_imu.csv` and corresponding `.csv` PPG files from a supplied directory. If a numeric recording identifier is present in the filename, the matching `pulseframe_session_<id>_metadata.json` can provide the activity-condition label. Output rows use trial letters rather than retaining the source filenames.

```bash
node analysis/phase3_m3_0_4_replay.mjs ./private-recordings ./analysis-output/m3_0_4_replay.csv
```

The M3.0.4 checked-in aggregate summary is `phase3_m3_0_4_summary.csv`; figures are in `figures/`. Regenerate the M3.0.4 calibration-gate figure with `python analysis/scripts/plot_m3_0_4_calibration.py`. Regenerate the M3.0.3 state-distribution and threshold figures with `python analysis/scripts/plot_m3_0_3_summary.py`. These results are descriptive pilot evidence from a single wearer, not clinical validation or a population-level estimate.

## Respiratory-modulation analysis

The optional Python script `scripts/analyze_breathing_trials.py` accepts a recording CSV and a matching processor-summary JSON. Run `python analysis/scripts/analyze_breathing_trials.py --help` for options. Install its dependencies with `python -m pip install -r requirements-analysis.txt`.

Do not commit raw physiological recordings, metadata containing identifiers, or exports with original session filenames. Use anonymized trial names for local analysis outputs.
