"""Unsupervised per-service detection, robust evidence, and incident grouping."""
from __future__ import annotations

from collections import defaultdict
from datetime import timedelta
from typing import Any

import numpy as np
from sklearn.ensemble import IsolationForest

from .schema import FEATURES, Observation, TelemetryError

MIN_BASELINE_ROWS = 40
MAX_SERVICES = 50
BASELINE_TAIL = 0.025
SEED = 42
METRIC_LABELS = {
    "request_count": "Request volume",
    "error_rate": "Error rate",
    "p95_latency_ms": "P95 latency",
    "cpu_pct": "CPU utilization",
}


def _group(rows: list[Observation]) -> dict[str, list[Observation]]:
    grouped: dict[str, list[Observation]] = defaultdict(list)
    for row in rows:
        grouped[row.service].append(row)
    return grouped


def _iso(row: Observation) -> str:
    spec = "milliseconds" if row.timestamp.microsecond else "seconds"
    return row.timestamp.isoformat(timespec=spec).replace("+00:00", "Z")


def _metric_evidence(values: np.ndarray, median: np.ndarray, spread: np.ndarray) -> list[dict[str, Any]]:
    z_scores = (values - median) / spread
    ranked = sorted(range(len(FEATURES)), key=lambda i: abs(z_scores[i]), reverse=True)
    return [{
        "metric": FEATURES[i],
        "label": METRIC_LABELS[FEATURES[i]],
        "value": round(float(values[i]), 8),
        "baseline_median": round(float(median[i]), 8),
        "deviation": round(float(z_scores[i]), 2),
        "direction": "above" if z_scores[i] >= 0 else "below",
    } for i in ranked]


def _incidents(points: list[dict[str, Any]]) -> list[dict[str, Any]]:
    by_service = defaultdict(list)
    for point in points:
        by_service[point["service"]].append(point)
    incidents = []
    for service, series in by_service.items():
        groups: list[list[dict]] = []
        previous = None
        for p in series:
            if not p["anomaly"]:
                previous = None
                continue
            if previous is None or p["_time"] - previous > timedelta(minutes=15):
                groups.append([])
            groups[-1].append(p)
            previous = p["_time"]
        for group in groups:
            peak = max(group, key=lambda p: p["severity"])
            evidence = peak["evidence"][:2]
            top = evidence[0]
            suggestion = {
                "request_count": "Inspect traffic changes, throttling and recent releases.",
                "error_rate": "Inspect error logs, recent changes and dependency health.",
                "p95_latency_ms": "Inspect traces, slow queries and upstream latency.",
                "cpu_pct": "Inspect resource saturation, workload changes and scaling.",
            }[top["metric"]]
            incidents.append({
                "service": service,
                "start": group[0]["timestamp"],
                "end": group[-1]["timestamp"],
                "windows": len(group),
                "severity": peak["severity"],
                "peak_timestamp": peak["timestamp"],
                "evidence": evidence,
                "summary": f"{top['label']} was {top['direction']} its healthy baseline at the peak.",
                "next_step": suggestion,
            })
    incidents.sort(key=lambda i: (-i["severity"], i["start"], i["service"]))
    for i, incident in enumerate(incidents, start=1):
        incident["id"] = f"INC-{i:03}"
    return incidents


def analyze(baseline: list[Observation], observed: list[Observation]) -> dict[str, Any]:
    """Fit on baseline only; observed data is never used for calibration."""
    if not baseline or not observed:
        raise TelemetryError("Both datasets need at least one row.")
    bases, obs = _group(baseline), _group(observed)
    if len(bases) > MAX_SERVICES or len(obs) > MAX_SERVICES:
        raise TelemetryError(f"Maximum supported services: {MAX_SERVICES}.")
    missing = sorted(set(obs) - set(bases))
    if missing:
        raise TelemetryError("No baseline for: " + ", ".join(missing))
    # Require time separation to avoid inadvertent training/test leakage.
    for service, rows in obs.items():
        if len(bases[service]) < MIN_BASELINE_ROWS:
            raise TelemetryError(f"{service} requires at least {MIN_BASELINE_ROWS} baseline windows.")
        if max(r.timestamp for r in bases[service]) >= min(r.timestamp for r in rows):
            raise TelemetryError(f"{service}: baseline must end before observed data begins.")
    points, svc_summary = [], []
    for service, rows in sorted(obs.items()):
        rows.sort(key=lambda row: row.timestamp)
        bases[service].sort(key=lambda row: row.timestamp)
        x_train = np.array([r.values for r in bases[service]], dtype=float)
        x_obs = np.array([r.values for r in rows], dtype=float)
        model = IsolationForest(n_estimators=100, random_state=SEED, n_jobs=1, contamination="auto")
        model.fit(x_train)
        train_scores = model.score_samples(x_train)
        scores = model.score_samples(x_obs)
        cutoff = float(np.quantile(train_scores, BASELINE_TAIL))
        median = np.median(x_train, axis=0)
        # Nonzero floors prevent absurd divisions on constant features.
        floor = np.array([1.0, 0.002, 1.0, 0.5])
        spread = np.maximum(1.4826 * np.median(np.abs(x_train - median), axis=0), floor)
        count = 0
        for row, values, score in zip(rows, x_obs, scores):
            anomaly = bool(score < cutoff)
            count += int(anomaly)
            evidence = _metric_evidence(values, median, spread) if anomaly else []
            # Heuristic ranking, not a probability: score margin + largest deviation.
            margin = max(0.0, cutoff - float(score))
            severity = 0
            if anomaly:
                deviation = min(abs(evidence[0]["deviation"]), 15)
                severity = min(100, round(50 + 180 * margin + 2 * deviation))
            points.append({
                "timestamp": _iso(row), "_time": row.timestamp,
                "service": service, "anomaly": anomaly,
                "score": round(float(score), 5), "severity": severity,
                "metrics": dict(zip(FEATURES, (float(v) for v in values))),
                "evidence": evidence,
            })
        svc_summary.append({
            "service": service, "windows": len(rows), "anomalies": count,
            "anomaly_rate": round(count / len(rows), 4),
            "baseline_windows": len(bases[service]),
            "score_threshold": round(cutoff, 5),
        })
    points.sort(key=lambda p: (p["_time"], p["service"]))
    incidents = _incidents(points)
    for p in points:
        del p["_time"]
    total = sum(p["anomaly"] for p in points)
    return {
        "summary": {
            "services": len(svc_summary), "windows": len(points),
            "anomalies": total, "incidents": len(incidents),
            "anomaly_rate": round(total / len(points), 4),
        },
        "services": svc_summary, "incidents": incidents, "points": points,
        "model": {
            "algorithm": "Isolation Forest",
            "baseline_tail": BASELINE_TAIL,
            "training": "Separate healthy baseline per service",
            "seed": SEED,
            "severity_note": "Severity ranks incidents on a heuristic scale of 0 to 100.",
        },
    }
