"""Compare all flags against suppressing isolated alerts, on synthetic data."""
import argparse
import json
from pathlib import Path

from tracemind.analyzer import analyze
from tracemind.demo import generate_demo, score_demo
from tracemind.schema import parse_csv


def evaluate(seed: int = 91, include_spikes: bool = False) -> dict:
    baseline, observed = generate_demo(seed, include_spikes=include_spikes)
    results = analyze(parse_csv(baseline), parse_csv(observed))
    return {
        "seed": seed,
        "scenario": "sustained + single-window spikes" if include_spikes else "sustained only",
        "all_flags": score_demo(observed, results),
        "at_least_two_windows": score_demo(observed, results, minimum_windows=2),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    result = {
        "dataset": "Synthetic service telemetry",
        "runs": [evaluate(seed, spikes) for spikes in (False, True) for seed in (91, 123, 2026)],
    }
    rendered = json.dumps(result, indent=2) + "\n"
    if args.output:
        args.output.write_text(rendered, encoding="utf-8")
    print(rendered)
