"""Regenerate committed synthetic CSVs: python -m scripts.generate_data."""
from pathlib import Path
from tracemind.demo import generate_demo

if __name__ == "__main__":
    root = Path(__file__).resolve().parents[1] / "data"
    root.mkdir(exist_ok=True)
    for name, data in zip(("baseline.csv", "observed.csv"), generate_demo()):
        (root / name).write_text(data, encoding="utf-8")
    print("Demo CSVs regenerated.")
