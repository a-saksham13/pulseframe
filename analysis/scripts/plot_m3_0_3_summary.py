"""Regenerate anonymized M3.0.3 motion summary figures from trial-labelled CSV."""
from __future__ import annotations

import argparse
import csv
from pathlib import Path

import matplotlib.pyplot as plt
import numpy as np


ROOT = Path(__file__).resolve().parents[1]
DEFAULT_INPUT = ROOT / "phase3_m3_0_3" / "m3_0_3_replay_summary.csv"
DEFAULT_OUTPUT = ROOT / "phase3_m3_0_3"


def read_rows(path: Path) -> list[dict[str, str]]:
    with path.open(newline="", encoding="utf-8") as handle:
        rows = list(csv.DictReader(handle))
    required = {
        "trial", "location", "condition", "stationary_windows",
        "low_level_motion_windows", "general_motion_windows",
        "walking_like_windows", "warming_up_windows", "calibrating_windows",
        "stationary_accel_limit_mg", "stationary_gyro_limit_dps",
    }
    if not rows or not required.issubset(rows[0]):
        missing = sorted(required.difference(rows[0] if rows else {}))
        raise ValueError(f"Summary CSV is empty or missing columns: {missing}")
    if any(not row["trial"].isalpha() for row in rows):
        raise ValueError("The summary must use anonymized alphabetic trial labels.")
    return rows


def label(row: dict[str, str]) -> str:
    condition = row["condition"].replace("_", " ")
    short = {'head movement': 'head move', 'walking': 'walk', 'rest': 'rest', 'recovery': 'recovery'}.get(condition, condition)
    return f"Trial {row['trial']}\n{row['location'].title()} · {short}"


def plot_state_distribution(rows: list[dict[str, str]], output: Path) -> None:
    fields = [
        ("stationary_windows", "Stationary"),
        ("low_level_motion_windows", "Low-level motion"),
        ("general_motion_windows", "General motion"),
        ("walking_like_windows", "Walking-like"),
        ("warming_up_windows", "Warming up"),
        ("calibrating_windows", "Calibrating"),
    ]
    x = np.arange(len(rows))
    bottom = np.zeros(len(rows), dtype=float)
    fig, ax = plt.subplots(figsize=(12, 5.5))
    for field, name in fields:
        values = np.array([float(row[field] or 0) for row in rows])
        ax.bar(x, values, bottom=bottom, label=name)
        bottom += values
    ax.set_title("M3.0.3 motion-state replay across eight pilot trials")
    ax.set_ylabel("IMU windows")
    ax.set_xticks(x, [label(row) for row in rows])
    ax.tick_params(axis='x', labelsize=9)
    ax.legend(ncol=3, loc="upper center", bbox_to_anchor=(0.5, -0.18), frameon=False)
    ax.grid(axis="y", alpha=0.2)
    fig.tight_layout()
    fig.savefig(output, dpi=180, bbox_inches="tight")
    plt.close(fig)


def plot_calibration_thresholds(rows: list[dict[str, str]], output: Path) -> None:
    x = np.arange(len(rows))
    width = 0.36
    accel = [float(row["stationary_accel_limit_mg"]) for row in rows]
    gyro = [float(row["stationary_gyro_limit_dps"]) for row in rows]
    fig, left = plt.subplots(figsize=(12, 5.5))
    right = left.twinx()
    left.bar(x - width / 2, accel, width, label="Stationary acceleration limit (mg)", hatch='//', edgecolor='black', linewidth=0.5)
    right.bar(x + width / 2, gyro, width, label="Stationary gyro limit (°/s)", hatch='..', edgecolor='black', linewidth=0.5)
    fig.suptitle("M3.0.3 session-adaptive thresholds by anonymized trial")
    left.set_ylabel("Acceleration limit (mg)")
    right.set_ylabel("Gyroscope limit (°/s)")
    left.set_xticks(x, [label(row) for row in rows])
    left.tick_params(axis='x', labelsize=9)
    left.grid(axis="y", alpha=0.2)
    handles1, labels1 = left.get_legend_handles_labels()
    handles2, labels2 = right.get_legend_handles_labels()
    fig.legend(handles1 + handles2, labels1 + labels2, loc="upper center", bbox_to_anchor=(0.5, 0.91), ncol=2, frameon=False)
    fig.subplots_adjust(top=0.80, bottom=0.25)
    fig.savefig(output, dpi=180, bbox_inches="tight")
    plt.close(fig)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, default=DEFAULT_INPUT, help="Trial-labelled summary CSV")
    parser.add_argument("--output-dir", type=Path, default=DEFAULT_OUTPUT, help="Directory for PNG figures")
    args = parser.parse_args()
    rows = read_rows(args.input)
    args.output_dir.mkdir(parents=True, exist_ok=True)
    plot_state_distribution(rows, args.output_dir / "motion_state_distribution_m3_0_3.png")
    plot_calibration_thresholds(rows, args.output_dir / "baseline_thresholds_m3_0_3.png")
    print(f"Generated anonymized M3.0.3 figures in {args.output_dir}")


if __name__ == "__main__":
    main()
