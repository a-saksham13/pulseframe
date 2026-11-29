"""Plot the anonymized M3.0.4 stationary-calibration pilot results."""
from __future__ import annotations

import argparse
import csv
from pathlib import Path

import matplotlib.pyplot as plt

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_INPUT = ROOT / "phase3_m3_0_4_summary.csv"
DEFAULT_OUTPUT = ROOT / "figures" / "phase3_m3_0_4_calibration_gate.png"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, default=DEFAULT_INPUT)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    args = parser.parse_args()
    with args.input.open(newline="", encoding="utf-8") as handle:
        rows = list(csv.DictReader(handle))
    required = {"trial", "condition", "accel_p90_mg", "gyro_p90_dps"}
    if not rows or not required.issubset(rows[0]):
        raise ValueError(f"Summary CSV must contain: {sorted(required)}")
    if any(not row["trial"].isalpha() for row in rows):
        raise ValueError("Calibration plot requires anonymized alphabetic trial labels")

    short_conditions = {
        'Resting / stationary': 'Rest',
        'Gentle head movement': 'Head movement',
        'Walking': 'Walking',
        'Recovery after movement': 'Recovery',
    }
    labels = [f"Trial {row['trial']}\n{short_conditions.get(row['condition'], row['condition'])}" for row in rows]
    accel = [float(row["accel_p90_mg"]) for row in rows]
    gyro = [float(row["gyro_p90_dps"]) for row in rows]
    fig, (left, right) = plt.subplots(1, 2, figsize=(12, 5.2))
    x = range(len(rows))
    left.bar(x, accel, label="Acceleration p90")
    left.axhline(20, linestyle="--", label="Acceptance limit: 20 mg")
    left.set_title("Acceleration p90")
    left.set_ylabel("mg")
    left.set_xticks(list(x), labels, fontsize=9)
    left.legend(frameon=False)
    left.grid(axis="y", alpha=0.2)

    right.bar(x, gyro, label="Gyroscope p90")
    right.axhline(2.2, linestyle="--", label="Acceptance limit: 2.2 °/s")
    right.set_title("Gyroscope p90")
    right.set_ylabel("°/s")
    right.set_xticks(list(x), labels, fontsize=9)
    right.legend(frameon=False)
    right.grid(axis="y", alpha=0.2)
    fig.suptitle("M3.0.4 stationary-baseline gate across four nose-mounted trials")
    fig.tight_layout()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(args.output, dpi=180, bbox_inches="tight")
    plt.close(fig)
    print(f"Generated {args.output}")


if __name__ == "__main__":
    main()
