"""Exploratory comparison of two PulseFrame finger PPG recordings.

This script recreates the three respiratory surrogate features used by the
M2.5.3 browser processor (RIAV, RIIV, RIFV) from the browser processor's
selected IR pulse landmarks. Outputs are descriptive research artifacts only.
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pandas as pd
import matplotlib.pyplot as plt
from scipy.signal import butter, sosfiltfilt, find_peaks, welch, detrend
from scipy.integrate import trapezoid
from scipy.integrate import trapezoid

ROOT = Path(__file__).resolve().parents[1]
DATA_ROOT = ROOT / "analysis" / "input"
PLOT_ROOT = ROOT / "analysis" / "plots"
SUMMARY_PATH = ROOT / "analysis" / "breathing_trial_summary.csv"
JS_SUMMARY = ROOT / "analysis" / "js_processor_summary.json"
FS = 100.0


def load_js_summary():
    return json.loads(JS_SUMMARY.read_text(encoding="utf-8"))


def bandpass(x, low, high, fs, order=3):
    sos = butter(order, [low, high], btype="bandpass", fs=fs, output="sos")
    return sosfiltfilt(sos, np.asarray(x, dtype=float))


def feature_series(data, selected_peaks, polarity):
    raw_red = data["red"].to_numpy(dtype=float)
    raw_ir = data["ir"].to_numpy(dtype=float)
    oriented = bandpass(raw_ir, 0.5, 8.0, FS, order=2) * polarity

    troughs, _ = find_peaks(
        -oriented,
        distance=max(1, round(0.30 * FS)),
        prominence=max(0.08 * np.std(oriented), 1e-8),
    )

    features = []
    for left, right in zip(troughs[:-1], troughs[1:]):
        if right - left < round(0.30 * FS):
            continue
        inside = [p for p in selected_peaks if left < p < right]
        if not inside:
            continue
        peak = max(inside, key=lambda p: oriented[p])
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
    idx = int(np.argmax(pb))
    peak_f = float(fb[idx])
    total = float(trapezoid(pb, fb))
    width = max(0.03, 1.5 * fs / len(x))
    near = np.abs(fb - peak_f) <= width
    if np.count_nonzero(near) > 1:
        near_power = float(trapezoid(pb[near], fb[near]))
    else:
        delta = float(fb[1] - fb[0]) if len(fb) > 1 else 1.0
        near_power = float(pb[idx] * delta)
    return {
        "candidate_bpm": peak_f * 60.0,
        "concentration": min(1.0, max(0.0, near_power / max(total, 1e-15))),
        "dominant_hz": peak_f,
        "band_power": total,
    }


def plot_trial(name, data, js, features, series):
    t = data.time_s.to_numpy(dtype=float)
    ir = data.ir.to_numpy(dtype=float)
    ir_resp = bandpass(ir, 0.08, 0.60, FS, order=3)
    hr_ir = bandpass(ir, 0.5, 4.0, FS, order=3)
    fig, axes = plt.subplots(5, 1, figsize=(13, 13), constrained_layout=True)
    fig.suptitle(
        f"{name}: {'controlled deep breathing' if name == 'finger_10' else 'breathing not controlled'}\n"
        f"Duration {t[-1]:.1f}s · JS HR {js['hr']:.1f} BPM · HR SQI {js['qualityScore']:.3f}",
        fontsize=14,
    )
    axes[0].plot(t, ir, lw=0.65)
    axes[0].set_title("Raw IR PPG (large DC component plus pulsatile and slow variation)")
    axes[0].set_ylabel("ADC counts")
    axes[0].grid(alpha=0.25)

    axes[1].plot(t, ir_resp, color="tab:orange", lw=0.85)
    axes[1].set_title("IR low-frequency component (0.08–0.60 Hz; includes respiration, drift and movement)")
    axes[1].set_ylabel("Filtered counts")
    axes[1].grid(alpha=0.25)

    axes[2].plot(t, hr_ir, color="tab:green", lw=0.75)
    axes[2].set_title("Cardiac-band IR (0.5–4 Hz), shown for context")
    axes[2].set_ylabel("Filtered counts")
    axes[2].grid(alpha=0.25)

    metrics = js["respiratory"]["methods"]
    colors = {"riav": "tab:blue", "riiv": "tab:orange", "rifv": "tab:green"}
    labels = {"riav": "RIAV", "riiv": "RIIV", "rifv": "RIFV"}
    for key in ["riav", "riiv", "rifv"]:
        axes[3].plot(series["time_s"], series[key], label=labels[key], lw=1.0, color=colors[key])
    axes[3].set_title("Normalized respiratory surrogate features after 0.10–0.60 Hz filtering")
    axes[3].set_ylabel("z-score")
    axes[3].legend(ncol=3, loc="upper right")
    axes[3].grid(alpha=0.25)

    for key in ["riav", "riiv", "rifv"]:
        m = respiratory_spectral_metrics(series[key])
        f, p = welch(series[key], fs=4.0, nperseg=min(len(series[key]), 240), noverlap=min(len(series[key]), 240)//2)
        band = (f >= 0.10) & (f <= 0.60)
        axes[4].plot(
            f[band] * 60, p[band], color=colors[key], lw=1.2,
            label=f"{labels[key]}: {m['candidate_bpm']:.1f}/min, C={m['concentration']:.2f}"
        )
    axes[4].set_title("Respiratory feature spectra (frequency expressed as breaths/min; exploratory)")
    axes[4].set_xlabel("Candidate respiratory frequency (breaths/min)")
    axes[4].set_ylabel("PSD (relative units)")
    axes[4].legend(loc="upper right", fontsize=8)
    axes[4].grid(alpha=0.25)

    fig.savefig(PLOT_ROOT / f"{name}_respiratory_analysis.png", dpi=160)
    plt.close(fig)


def plot_comparison(series_map, js_map):
    fig, axes = plt.subplots(3, 2, figsize=(14, 10), constrained_layout=True)
    names = ["finger_9", "finger_10"]
    colors = {"riav": "tab:blue", "riiv": "tab:orange", "rifv": "tab:green"}
    for col, name in enumerate(names):
        series = series_map[name]
        metrics = js_map[name]["respiratory"]["methods"]
        for key in ["riav", "riiv", "rifv"]:
            axes[0, col].plot(series["time_s"], series[key], label=key.upper(), color=colors[key], lw=1)
            f, p = welch(series[key], fs=4.0, nperseg=min(len(series[key]), 240), noverlap=min(len(series[key]), 240)//2)
            band = (f >= 0.10) & (f <= 0.60)
            axes[1, col].plot(f[band] * 60, p[band], label=key.upper(), color=colors[key], lw=1.2)
        axes[0, col].set_title(f"{name}: normalized respiratory features")
        axes[0, col].set_xlabel("Time (s)")
        axes[0, col].set_ylabel("z-score")
        axes[0, col].grid(alpha=0.25)
        axes[0, col].legend()
        axes[1, col].set_title(f"{name}: respiratory spectra")
        axes[1, col].set_xlabel("Frequency (breaths/min)")
        axes[1, col].set_ylabel("PSD")
        axes[1, col].grid(alpha=0.25)
        axes[1, col].legend()

        txt = []
        for key in ["RIAV", "RIIV", "RIFV"]:
            m = metrics[key]
            txt.append(f"{key}: {m['candidateRrBpm']:.1f} bpm; concentration {m['quality']:.2f}; {m['status']}")
        txt.append(f"Consensus: {js_map[name]['respiratory']['status']}")
        axes[2, col].axis("off")
        axes[2, col].text(0.01, 0.95, "\n".join(txt), va="top", fontsize=10, family="monospace")
    fig.suptitle("Controlled versus uncontrolled breathing: PPG-derived respiratory surrogates", fontsize=14)
    fig.savefig(PLOT_ROOT / "breathing_condition_comparison.png", dpi=160)
    plt.close(fig)


def main():
    PLOT_ROOT.mkdir(parents=True, exist_ok=True)
    js_map = load_js_summary()
    results = []
    series_map = {}
    for name in ["finger_9", "finger_10"]:
        data = pd.read_csv(DATA_ROOT / f"pulseframe_{name}.csv")
        js = js_map[name]
        features, series = feature_series(data, js["peaks"], js["polarity"])
        series_map[name] = series
        plot_trial(name, data, js, features, series)
        row = {
            "recording": name,
            "condition": "natural_or_uncontrolled" if name == "finger_9" else "controlled_deep_breathing",
            "duration_s": float(data.time_s.iloc[-1]),
            "samples": len(data),
            "missing_sample_indices": int((data.sample_index.diff().dropna() != 1).sum()),
            "hr_candidate_bpm_full_record": js["hr"],
            "hr_quality_label": js["quality"],
            "hr_quality_score_experimental": js["qualityScore"],
            "hr_event_agreement": js["eventAgreement"],
            "resp_consensus_bpm_full_record": js["respiratory"]["consensusRrBpm"],
            "resp_consensus_status": js["respiratory"]["status"],
            "resp_feature_count": js["respiratory"]["featureCount"],
        }
        for key in ["RIAV", "RIIV", "RIFV"]:
            m = js["respiratory"]["methods"][key]
            row[f"{key.lower()}_candidate_bpm"] = m["candidateRrBpm"]
            row[f"{key.lower()}_concentration"] = m["quality"]
            row[f"{key.lower()}_status"] = m["status"]
        results.append(row)
    plot_comparison(series_map, js_map)
    pd.DataFrame(results).to_csv(SUMMARY_PATH, index=False)
    print(pd.DataFrame(results).to_string(index=False))
    print("Saved plots to", PLOT_ROOT)


if __name__ == "__main__":
    main()
