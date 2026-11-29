"""Explore PPG-derived respiratory surrogate features for one recording.

Usage:
    python analysis/scripts/analyze_breathing_trials.py recording.csv processor-summary.json \
        --summary-key recording_key --label "Trial A" --output-dir analysis/output

The JSON summary must contain the selected IR pulse landmarks (`peaks`),
`polarity`, the processor's `hr` and `qualityScore`, and a `respiratory`
summary. The script produces descriptive research plots and a CSV summary;
it does not validate respiratory rate.
"""
from __future__ import annotations

import argparse
import json
import re
from pathlib import Path

import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
from scipy.integrate import trapezoid
from scipy.signal import butter, detrend, find_peaks, sosfiltfilt, welch

FS = 100.0


def load_summary(path: Path, key: str | None) -> dict:
    payload = json.loads(path.read_text(encoding="utf-8"))
    if key:
        if not isinstance(payload, dict) or key not in payload:
            raise ValueError(f"Summary key {key!r} was not found in {path}")
        payload = payload[key]
    if not isinstance(payload, dict) or not {"peaks", "polarity", "hr", "qualityScore", "respiratory"}.issubset(payload):
        raise ValueError("Processor summary must contain peaks, polarity, hr, qualityScore and respiratory fields")
    return payload


def bandpass(x, low, high, fs, order=3):
    sos = butter(order, [low, high], btype="bandpass", fs=fs, output="sos")
    return sosfiltfilt(sos, np.asarray(x, dtype=float))


def feature_series(data: pd.DataFrame, selected_peaks, polarity):
    raw_red = data["red"].to_numpy(dtype=float)
    raw_ir = data["ir"].to_numpy(dtype=float)
    oriented = bandpass(raw_ir, 0.5, 8.0, FS, order=2) * float(polarity)
    troughs, _ = find_peaks(
        -oriented,
        distance=max(1, round(0.30 * FS)),
        prominence=max(0.08 * np.std(oriented), 1e-8),
    )

    selected_peaks = [int(value) for value in selected_peaks if 0 <= int(value) < len(raw_ir)]
    features = []
    for left, right in zip(troughs[:-1], troughs[1:]):
        if right - left < round(0.30 * FS):
            continue
        inside = [peak for peak in selected_peaks if left < peak < right]
        if not inside:
            continue
        peak = max(inside, key=lambda value: oriented[value])
        fraction = (peak - left) / (right - left)
        red_dc = raw_red[left] + fraction * (raw_red[right] - raw_red[left])
        ir_dc = raw_ir[left] + fraction * (raw_ir[right] - raw_ir[left])
        red_ac = abs(raw_red[peak] - red_dc)
        ir_ac = abs(raw_ir[peak] - ir_dc)
        ibi = (right - left) / FS
        if ir_dc <= 0 or ibi <= 0:
            continue
        features.append({
            "time_s": peak / FS,
            "riav": ir_ac / abs(ir_dc),
            "riiv": ir_dc,
            "rifv": 1.0 / ibi,
            "red_riav": red_ac / abs(red_dc) if red_dc else np.nan,
        })

    frame = pd.DataFrame(features)
    if len(frame) < 20:
        raise ValueError("Not enough usable pulse features for respiratory analysis")

    t0, t1 = frame.time_s.iloc[0], frame.time_s.iloc[-1]
    t_uniform = np.arange(t0, t1, 0.25)
    if len(t_uniform) < 80:
        raise ValueError("At least 20 seconds of uniform respiratory features are required")
    out = {"time_s": t_uniform}
    for name in ["riav", "riiv", "rifv"]:
        y = np.interp(t_uniform, frame.time_s, frame[name])
        y = detrend(y, type="linear")
        y = bandpass(y, 0.10, 0.60, 4.0, order=3)
        sd = np.std(y)
        out[name] = (y - np.mean(y)) / sd if sd > 1e-12 else np.zeros_like(y)
    return frame, out


def respiratory_spectral_metrics(x, fs=4.0):
    x = np.asarray(x, dtype=float)
    nperseg = min(len(x), 240)
    f, p = welch(x, fs=fs, nperseg=nperseg, noverlap=nperseg // 2)
    band = (f >= 0.10) & (f <= 0.60)
    if not np.any(band):
        return {"candidate_bpm": np.nan, "concentration": np.nan}
    fb, pb = f[band], p[band]
    index = int(np.argmax(pb))
    peak_f = float(fb[index])
    total = float(trapezoid(pb, fb))
    width = max(0.03, 1.5 * fs / len(x))
    near = np.abs(fb - peak_f) <= width
    if np.count_nonzero(near) > 1:
        near_power = float(trapezoid(pb[near], fb[near]))
    else:
        delta = float(fb[1] - fb[0]) if len(fb) > 1 else 1.0
        near_power = float(pb[index] * delta)
    return {
        "candidate_bpm": peak_f * 60.0,
        "concentration": min(1.0, max(0.0, near_power / max(total, 1e-15))),
        "dominant_hz": peak_f,
        "band_power": total,
    }


def plot_trial(label, data, processor_summary, series, output_path):
    t = data["time_s"].to_numpy(dtype=float)
    ir = data["ir"].to_numpy(dtype=float)
    ir_resp = bandpass(ir, 0.08, 0.60, FS, order=3)
    hr_ir = bandpass(ir, 0.5, 4.0, FS, order=3)
    fig, axes = plt.subplots(5, 1, figsize=(13, 13), constrained_layout=True)
    fig.suptitle(
        f"{label}: exploratory PPG respiratory analysis\n"
        f"Duration {t[-1] - t[0]:.1f}s · pulse candidate {processor_summary['hr']:.1f} BPM · "
        f"experimental signal score {processor_summary['qualityScore']:.3f}",
        fontsize=14,
    )
    axes[0].plot(t, ir, lw=0.65)
    axes[0].set_title("Raw IR PPG")
    axes[0].set_ylabel("ADC counts")
    axes[0].grid(alpha=0.25)

    axes[1].plot(t, ir_resp, lw=0.85)
    axes[1].set_title("IR low-frequency component (0.08–0.60 Hz; may include respiration, drift and movement)")
    axes[1].set_ylabel("Filtered counts")
    axes[1].grid(alpha=0.25)

    axes[2].plot(t, hr_ir, lw=0.75)
    axes[2].set_title("Cardiac-band IR (0.5–4 Hz)")
    axes[2].set_ylabel("Filtered counts")
    axes[2].grid(alpha=0.25)

    labels = {"riav": "RIAV", "riiv": "RIIV", "rifv": "RIFV"}
    colors = {"riav": "tab:blue", "riiv": "tab:orange", "rifv": "tab:green"}
    for key in labels:
        axes[3].plot(series["time_s"], series[key], label=labels[key], lw=1.0, color=colors[key])
    axes[3].set_title("Normalized respiratory-surrogate features after 0.10–0.60 Hz filtering")
    axes[3].set_ylabel("z-score")
    axes[3].legend(ncol=3, loc="upper right")
    axes[3].grid(alpha=0.25)

    spectral_rows = []
    for key in labels:
        metrics = respiratory_spectral_metrics(series[key])
        frequencies, power = welch(series[key], fs=4.0, nperseg=min(len(series[key]), 240),
                                   noverlap=min(len(series[key]), 240) // 2)
        band = (frequencies >= 0.10) & (frequencies <= 0.60)
        axes[4].plot(frequencies[band] * 60, power[band], color=colors[key], lw=1.2,
                     label=f"{labels[key]}: {metrics['candidate_bpm']:.1f}/min, C={metrics['concentration']:.2f}")
        spectral_rows.append({"feature": labels[key], **metrics})
    axes[4].set_title("Respiratory-feature spectra (exploratory candidates, not validated rates)")
    axes[4].set_xlabel("Candidate frequency (breaths/min)")
    axes[4].set_ylabel("PSD (relative units)")
    axes[4].legend(loc="upper right", fontsize=8)
    axes[4].grid(alpha=0.25)

    fig.savefig(output_path, dpi=160)
    plt.close(fig)
    return spectral_rows


def parse_args():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("recording_csv", type=Path)
    parser.add_argument("processor_summary_json", type=Path)
    parser.add_argument("--summary-key", help="Key selecting one recording in a multi-recording JSON summary")
    parser.add_argument("--label", default="Recording", help="Neutral plot title for this recording")
    parser.add_argument("--output-dir", type=Path, default=Path("analysis/output"))
    return parser.parse_args()


def main():
    args = parse_args()
    data = pd.read_csv(args.recording_csv)
    required = {"red", "ir"}
    if not required.issubset(data.columns):
        raise ValueError("Recording CSV must include red and ir columns")
    if "time_s" not in data.columns:
        if "sample_index" in data.columns:
            data["time_s"] = data["sample_index"].astype(float) / FS
        else:
            data["time_s"] = np.arange(len(data), dtype=float) / FS
    processor_summary = load_summary(args.processor_summary_json, args.summary_key)
    features, series = feature_series(data, processor_summary["peaks"], processor_summary["polarity"])

    args.output_dir.mkdir(parents=True, exist_ok=True)
    label_slug = re.sub(r"[^a-zA-Z0-9_-]+", "_", args.label).strip("_") or "recording"
    plot_path = args.output_dir / f"{label_slug}_respiratory_analysis.png"
    spectral_rows = plot_trial(args.label, data, processor_summary, series, plot_path)

    row = {
        "label": args.label,
        "source_file": args.recording_csv.name,
        "duration_seconds": float(data.time_s.iloc[-1] - data.time_s.iloc[0]),
        "samples": len(data),
        "pulse_candidate_bpm": processor_summary["hr"],
        "experimental_signal_score": processor_summary["qualityScore"],
        "respiratory_status": processor_summary["respiratory"].get("status"),
        "respiratory_consensus_candidate_bpm": processor_summary["respiratory"].get("consensusRrBpm"),
        "usable_pulse_features": len(features),
    }
    for item in spectral_rows:
        prefix = item["feature"].lower()
        row[f"{prefix}_candidate_bpm"] = item["candidate_bpm"]
        row[f"{prefix}_concentration"] = item["concentration"]
    summary_path = args.output_dir / f"{label_slug}_respiratory_summary.csv"
    pd.DataFrame([row]).to_csv(summary_path, index=False)
    print(f"Saved plot: {plot_path}")
    print(f"Saved summary: {summary_path}")
    print(pd.DataFrame([row]).to_string(index=False))


if __name__ == "__main__":
    main()
