"""Deterministic synthetic telemetry for a reproducible demo and evaluation."""
from __future__ import annotations

import csv
import io
from datetime import datetime, timedelta, timezone
import random

from .schema import REQUIRED

SERVICES = {
    "api-gateway": (850, .012, 110, 36),
    "auth-service": (420, .008, 75, 28),
    "search-service": (610, .015, 150, 43),
    "order-service": (290, .010, 125, 32),
}


def generate_demo(seed: int = 91, *, include_spikes: bool = False) -> tuple[str, str]:
    rng = random.Random(seed)
    start = datetime(2026, 1, 1, 9, tzinfo=timezone.utc)

    def series(offset: int, length: int, inject: bool) -> str:
        buf = io.StringIO()
        writer = csv.writer(buf, lineterminator="\n")
        writer.writerow([*REQUIRED, "label"])
        for n in range(length):
            ts = (start + timedelta(minutes=offset + n)).isoformat().replace("+00:00", "Z")
            for svc, (requests, errors, latency, cpu) in SERVICES.items():
                req = max(0, round(rng.gauss(requests, requests * .045)))
                err = max(0, rng.gauss(errors, .0025))
                lat = max(0, rng.gauss(latency, latency * .055))
                load = max(0, min(100, rng.gauss(cpu, 3)))
                label = 0
                if inject and svc == "search-service" and 19 <= n < 30:
                    lat *= 4.5
                    load = min(100, load + 47)
                    err += .12
                    label = 1
                if inject and svc == "auth-service" and 42 <= n < 50:
                    err += .25
                    lat *= 2.9
                    label = 1
                if inject and svc == "api-gateway" and 57 <= n < 66:
                    req *= 3
                    load = min(100, load + 45)
                    lat *= 3
                    label = 1
                if inject and include_spikes and svc == "order-service" and n in (7, 34, 71):
                    err += .21
                    lat *= 3
                    load += 34
                    label = 1
                writer.writerow([ts, svc, req, round(err, 5), round(lat, 2), round(load, 2), label])
        return buf.getvalue()

    return series(0, 160, False), series(161, 80, True)


def score_demo(observed: str, result: dict, minimum_windows: int = 1) -> dict:
    """Join held-out labels after prediction, optionally suppressing short incidents."""
    from sklearn.metrics import confusion_matrix, precision_recall_fscore_support

    labels = {
        (row["timestamp"], row["service"]): int(row["label"])
        for row in csv.DictReader(io.StringIO(observed))
    }
    keep = {
        (i["service"], i["start"], i["end"])
        for i in result["incidents"] if i["windows"] >= minimum_windows
    }
    truth, predicted = [], []
    for point in result["points"]:
        timestamp, service = point["timestamp"], point["service"]
        truth.append(labels[timestamp, service])
        included = point["anomaly"] and any(
            s == service and start <= timestamp <= end for s, start, end in keep
        )
        predicted.append(int(included))
    precision, recall, f1, _ = precision_recall_fscore_support(
        truth, predicted, average="binary", zero_division=0
    )
    tn, fp, fn, tp = confusion_matrix(truth, predicted, labels=[0, 1]).ravel()
    return {
        "windows": len(truth),
        "precision": round(float(precision), 4),
        "recall": round(float(recall), 4),
        "f1": round(float(f1), 4),
        "confusion_matrix": {
            "true_negative": int(tn), "false_positive": int(fp),
            "false_negative": int(fn), "true_positive": int(tp),
        },
    }
