"""Regression tests for CSV validation, temporal separation, scoring and grouping."""
import json
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

from tracemind.analyzer import _incidents, analyze
from tracemind.demo import generate_demo, score_demo
from tracemind.schema import REQUIRED, TelemetryError, parse_csv

ROOT = Path(__file__).resolve().parents[1]
HEADER = ",".join(REQUIRED) + "\n"
ROW = "2026-01-01T10:00:00Z,search,150,0.02,120.5,37"


class IngestionTests(unittest.TestCase):
    def test_normalizes_offsets_and_bom(self):
        csv = "\ufeff" + HEADER + ROW.replace("10:00:00Z", "15:30:00+05:30")
        self.assertEqual(parse_csv(csv), parse_csv(HEADER + ROW))

    def test_order_and_millisecond_precision(self):
        rows = parse_csv(HEADER + ROW.replace("00Z", "00.125Z") + "\n" + ROW)
        self.assertEqual(rows[1].timestamp.microsecond, 125000)
        self.assertLess(rows[0].timestamp, rows[1].timestamp)

    def test_same_instant_with_two_offsets_is_duplicate(self):
        duplicate = ROW.replace("10:00:00Z", "15:30:00+05:30")
        with self.assertRaisesRegex(TelemetryError, "duplicate"):
            parse_csv(HEADER + ROW + "\n" + duplicate)

    def test_missing_duplicate_and_extra_fields(self):
        for bad in ("", HEADER, "timestamp,service\n", HEADER + ROW + ",other",
                    HEADER.replace("service", "service,service"), HEADER + '"unclosed'):
            with self.subTest(bad=bad), self.assertRaises(TelemetryError):
                parse_csv(bad)

    def test_invalid_metrics_and_service_names(self):
        for old, bad in [
            ("150", "-1"), ("150", "0.25"), ("150", "1e80"), ("0.02", "2"),
            ("0.02", "NaN"), ("120.5", "inf"), ("120.5", "-1"),
            ("37", "101"), ("search", "<img>"), ("search", "=SUM()"),
            ("00Z", "00")
        ]:
            with self.subTest(bad=bad), self.assertRaises(TelemetryError):
                parse_csv(HEADER + ROW.replace(old, bad))

    def test_file_limits(self):
        with self.assertRaisesRegex(TelemetryError, "character limit"):
            parse_csv("x" * 2_000_001)
        rows = [ROW.replace("search", f"svc{i}") for i in range(10_001)]
        with self.assertRaisesRegex(TelemetryError, "row limit"):
            parse_csv(HEADER + "\n".join(rows))


class DetectionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.b, cls.o = generate_demo()
        cls.baseline, cls.observed = parse_csv(cls.b), parse_csv(cls.o)
        cls.result = analyze(cls.baseline, cls.observed)

    def test_samples_are_reproducible(self):
        for name, content in (("baseline", self.b), ("observed", self.o)):
            self.assertEqual((ROOT / "data" / (name + ".csv")).read_text(), content)

    def test_no_label_leakage(self):
        altered = "\n".join(row.rsplit(",", 1)[0] + ",IGNORE" for row in self.o.splitlines()[1:])
        self.assertEqual(parse_csv(HEADER.strip() + ",label\n" + altered), self.observed)
        self.assertEqual(len(self.observed[0].values), 4)

    def test_model_is_deterministic_for_unsorted_input(self):
        result = analyze(self.baseline[::-1], self.observed[::-1])
        self.assertEqual(self.result, result)
        json.dumps(result, allow_nan=False)

    def test_avoids_temporal_leakage(self):
        with self.assertRaisesRegex(TelemetryError, "must end before"):
            analyze(self.baseline, self.baseline)

    def test_missing_service_and_short_baseline(self):
        with self.assertRaisesRegex(TelemetryError, "No baseline"):
            analyze(self.baseline, parse_csv(HEADER + ROW))
        with self.assertRaisesRegex(TelemetryError, "at least 40"):
            analyze(self.baseline[:12], self.observed)

    def test_service_limit(self):
        many = parse_csv(HEADER + "\n".join(ROW.replace("search", f"svc{i}") for i in range(51)))
        with self.assertRaisesRegex(TelemetryError, "Maximum"):
            analyze(many, self.observed)

    def test_consistent_summary_and_explanations(self):
        result = self.result
        self.assertEqual(result["summary"]["windows"], 320)
        self.assertEqual(sum(i["windows"] for i in result["incidents"]), result["summary"]["anomalies"])
        for point in result["points"]:
            if point["anomaly"]:
                deviations = [abs(e["deviation"]) for e in point["evidence"]]
                self.assertEqual(deviations, sorted(deviations, reverse=True))
                self.assertTrue(50 <= point["severity"] <= 100)
            else:
                self.assertEqual(point["evidence"], [])
                self.assertEqual(point["severity"], 0)

    def test_threshold_is_independent_of_other_observations(self):
        single = analyze(self.baseline, [self.observed[0]])
        self.assertEqual(single["services"][0]["score_threshold"], self.result["services"][0]["score_threshold"])
        self.assertEqual(single["points"][0], self.result["points"][0])

    def test_synthetic_smoke_test(self):
        scores = score_demo(self.o, self.result)
        self.assertGreaterEqual(scores["recall"], .85)
        self.assertGreater(scores["precision"], .5)

    def test_short_spike_tradeoff(self):
        b, o = generate_demo(include_spikes=True)
        result = analyze(parse_csv(b), parse_csv(o))
        single = score_demo(o, result)
        sustained = score_demo(o, result, minimum_windows=2)
        self.assertLess(sustained["recall"], single["recall"])
        self.assertGreater(sustained["precision"], single["precision"])

    def test_grouping_splits_at_normal_windows_and_long_gaps(self):
        base = next(p for p in self.result["points"] if p["anomaly"])
        start = datetime(2026, 1, 1, tzinfo=timezone.utc)
        points = []
        for minutes in (0, 15, 16, 17, 33):
            t = start + timedelta(minutes=minutes)
            points.append({**base, "_time": t, "timestamp": t.isoformat(), "anomaly": minutes != 16})
        self.assertEqual(sorted(i["windows"] for i in _incidents(points)), [1, 1, 2])


if __name__ == "__main__":
    unittest.main()
