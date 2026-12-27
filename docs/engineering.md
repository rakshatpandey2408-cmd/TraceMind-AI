# TraceMind engineering walkthrough

## Follow one incident

In the default dataset, the search service slows down for 11 windows starting at 12:00 UTC. Its latency, CPU use and error rate rise together. The first place to look is the **Service metrics** chart with **search-service** selected. Switch between metrics, open the incident, and compare its peak values with the baseline.

A useful investigation question is whether the extra latency came from the service itself or a dependency. The four input metrics alone cannot answer that. A trace showing the duration of a downstream call would help distinguish those explanations.

## Read the code in this order

1. [demo.py](../tracemind/demo.py) generates a repeatable service workload and injects faults. Each of four services contributes 160 healthy training windows and 80 observation windows. The label column is reserved for evaluation.
2. [schema.py](../tracemind/schema.py) parses CSV text, normalizes timestamps, enforces numeric ranges and rejects duplicate time/service pairs.
3. [analyzer.py](../tracemind/analyzer.py) fits one model per service and returns service summaries, point scores and ranked incidents.
4. [api.py](../tracemind/api.py) exposes the pipeline over HTTP. An ASGI middleware counts actual bytes, so chunked requests face the same size limit. A synchronous analysis route runs in FastAPI’s worker thread pool.
5. [app.js](../tracemind/static/app.js) filters results, displays incident evidence and exports Markdown. [charts.js](../tracemind/static/charts.js) draws the time series locally with Canvas.
6. [evaluate.py](../scripts/evaluate.py) compares two alert policies across three seeds and two scenarios.

## Why separate services?

Normal traffic differs across services. The gateway usually sees about 850 requests per window, while the order service sees roughly 290. One global traffic cutoff would ignore that distinction. Per-service models capture the local baseline at the cost of extra fitting time and a cold-start problem for new services.

The application fits models on each upload. The built-in demo alone is cached. At larger scale, train models offline and version each model together with its feature schema, training date, cutoff and baseline statistics.

## How does the model make a decision?

An Isolation Forest repeatedly splits randomly selected features at random values. Unusual points often need fewer splits to separate them. Scikit-learn's `score_samples` returns lower scores for points that are easier to isolate.

For each service the model uses 100 trees and random seed 42. Its threshold is the 2.5th percentile of the scores on the healthy training data. The program checks that these timestamps precede the observations for that service. This guards against accidentally fitting on the incident under investigation.

The percentile sets an operating point. It does not ensure a 2.5% false positive rate on future data. Calibration uses training scores, so a more rigorous experiment would set aside a separate healthy calibration period and reserve a later period for testing.

## How is evidence calculated?

For each metric, the code computes a robust standardized deviation.

```text
median = middle baseline value
MAD    = median of absolute distances from the baseline median
scale  = max(1.4826 × MAD, metric floor)
z      = (observed value − median) / scale
```

The floors are 1 request, 0.002 error fraction, 1 ms latency and 0.5 CPU percentage points. They prevent division by zero. With a median latency of 100 ms and a MAD of 10 ms, an observed latency of 160 ms has a robust z of about 4.05.

The two largest absolute deviations at the highest-ranked window are shown to the reviewer. This separate diagnostic calculation helps identify unusual features. It does not attribute a specific tree's decision or establish causality.

## What does severity mean?

For a flagged window, TraceMind calculates a hand-designed priority score.

```text
margin   = max(0, cutoff − model score)
severity = min(100, round(50 + 180 × margin + 2 × min(largest |z|, 15)))
```

A normal window gets zero. Each incident inherits the maximum severity of its windows, with ties going to the first peak. An incident score of 90 cannot be interpreted as a 90% outage probability. Real priorities should incorporate user impact and service-level objectives.

## What is the cost of reducing noise?

Run `python -m scripts.evaluate`. The labels are joined to predictions only after fitting and scoring. For the original seed, 35 windows are flagged. Of those, 28 are injected anomalies. Precision is 28/35 and recall is 28/28.

The second policy retrospectively keeps groups of at least two flagged windows. In the mixed scenario, three genuine one-window spikes disappear. In a streaming system, waiting for a second flag would also delay notification. The current experiment measures window classification and leaves notification delay unmeasured.

## What can go wrong?

- **Drift and seasonality.** A holiday traffic surge could be unusual but healthy. Add hour-of-week baselines and compare on rolling time splits.
- **Flat baselines.** A feature with no training variation offers no useful tree splits. A numerical floor helps the diagnostic calculation but cannot fix a tree that never saw variation.
- **Correlated failures.** One downstream problem can trigger separate incidents for several services. Adding service dependency data could help connect them.
- **Missing data.** The chart joins available measurements, even across gaps. The grouping rule breaks after 15 minutes. Adapt the rule to the sampling interval for sparse datasets.
- **Synthetic bias.** The injected faults change several metrics sharply. Small, slow changes are harder to detect. Test those separately before trusting this result on a new workload.

## A useful next experiment

Create a gradual latency increase in one service without changing its other metrics. Compare the existing model with a simple latency threshold built from the same healthy baseline. Measure false alerts per hour and time to first detection, then write down which method works better and why. Keep the original scenarios as regression tests.
