"""Strict CSV ingestion; never execute user input."""
from __future__ import annotations

import csv
import io
import math
import re
from dataclasses import dataclass
from datetime import datetime, timezone

FEATURES = ("request_count", "error_rate", "p95_latency_ms", "cpu_pct")
REQUIRED = ("timestamp", "service", *FEATURES)
MAX_ROWS = 10_000
MAX_CSV_CHARS = 2_000_000
SERVICE_PATTERN = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$")


class TelemetryError(ValueError):
    pass


@dataclass(frozen=True)
class Observation:
    timestamp: datetime
    service: str
    values: tuple[float, ...]


def parse_csv(content: str) -> list[Observation]:
    if len(content) > MAX_CSV_CHARS:
        raise TelemetryError("CSV exceeds the 2 million character limit.")
    try:
        reader = csv.DictReader(io.StringIO(content.lstrip("\ufeff")), strict=True)
        if not reader.fieldnames or not set(REQUIRED).issubset(reader.fieldnames):
            raise TelemetryError("Missing required columns: " + ", ".join(REQUIRED))
        if len(set(reader.fieldnames)) != len(reader.fieldnames):
            raise TelemetryError("Duplicate CSV column names.")
        rows, keys = [], set()
        for row in reader:
            line = reader.line_num
            if len(rows) >= MAX_ROWS:
                raise TelemetryError(f"CSV exceeds the {MAX_ROWS:,} row limit.")
            try:
                if None in row or None in row.values():
                    raise ValueError("incorrect column count")
                stamp = row["timestamp"].strip()
                if not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})", stamp):
                    raise ValueError("use an ISO timestamp with a timezone")
                ts = datetime.fromisoformat(stamp.replace("Z", "+00:00"))
                if ts.tzinfo is None:
                    raise ValueError("timestamp must include a timezone")
                ts = ts.astimezone(timezone.utc)
                service = row["service"].strip()
                if not SERVICE_PATTERN.fullmatch(service):
                    raise ValueError("invalid service name")
                values = tuple(float(row[c]) for c in FEATURES)
                if not all(math.isfinite(v) for v in values):
                    raise ValueError("metrics must be finite")
                requests, errors, latency, cpu = values
                if (
                    not 0 <= requests <= 10**11 or not requests.is_integer()
                    or not 0 <= errors <= 1 or not 0 <= latency <= 10**9
                    or not 0 <= cpu <= 100
                ):
                    raise ValueError("invalid metric range (error_rate 0–1, cpu_pct 0–100)")
                key = (ts, service)
                if key in keys:
                    raise ValueError("duplicate timestamp/service pair")
            except (ValueError, TypeError, OverflowError) as exc:
                reason = str(exc) if len(str(exc)) < 140 else "invalid value"
                raise TelemetryError(f"Line {line} — {reason}") from exc
            keys.add(key)
            rows.append(Observation(ts, service, values))
    except csv.Error as exc:
        raise TelemetryError(f"Invalid CSV: {exc}") from exc
    if not rows:
        raise TelemetryError("CSV has no data rows.")
    return sorted(rows, key=lambda r: (r.timestamp, r.service))
