# TraceMind

**[Open the live dashboard](https://tracemind-ai.thankfulcider128.chatgpt.site)** · [Engineering walkthrough](docs/engineering.md) · [Evaluation results](docs/evaluation.json)

**Which service needs investigation, and what changed?** TraceMind learns a baseline for each service, flags unusual metric combinations, and groups related windows into incident candidates. Each candidate shows the two largest metric deviations at its peak and a suggested investigation.

The demo uses synthetic telemetry from four services. You can also analyze your own CSVs in the browser or run the Python API locally. No API key is needed.

## Explore in a minute

[Open TraceMind](https://tracemind-ai.thankfulcider128.chatgpt.site) or download [TraceMind-Demo.html](TraceMind-Demo.html) for an offline snapshot of the Python results.

1. Select **search-service** and **P95 latency**. Look at the rise around 12:00 UTC.
2. Open the highest-ranked incident for that service. Compare the peak with its baseline median.
3. Choose **All services** and open **Model** to see the confusion counts for this synthetic run.
4. Choose **Export report** to save a Markdown summary of the current service selection.

## How the hosted version works

The public site opens with the same scikit-learn results as the offline demo. Select **Import CSV** to download a pair of sample files or analyze your own. A JavaScript Web Worker trains an Isolation Forest in your browser and keeps both files on your device. The Python API runs separately on your machine.

Both implementations use 100 trees per service and a 2.5th-percentile cutoff. Their random split generators differ. On the bundled files the Python demo flags 35 windows and the browser model flags 39. The evaluation table below reports the Python results. Select **Model** to check which engine produced your current results.

## Run locally

Use Python 3.11 or 3.12. Run commands from the directory containing this README.

**Windows PowerShell**

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
.\.venv\Scripts\python.exe -m uvicorn tracemind.api:app --host 127.0.0.1 --port 8000
```

**macOS or Linux**

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements-dev.txt
python -m uvicorn tracemind.api:app --host 127.0.0.1 --port 8000
```

Open **[http://127.0.0.1:8000](http://127.0.0.1:8000)**. Choose **Import CSV**, select `data/baseline.csv` and `data/observed.csv`, then click **Analyze**. The default demo uses the same numbers. Only the built-in demo shows evaluation metrics because it has known labels.

For an optional container setup, run the following from the project root.

```bash
docker build -t tracemind .
docker run --rm -p 127.0.0.1:8000:8000 tracemind
```

## How it works

```mermaid
flowchart LR
  A[Healthy baseline] --> B[Validate and group by service]
  B --> C[Fit Isolation Forest]
  C --> D[Calibrate score cutoff]
  E[Later observations] --> F[Validate and score]
  D --> F
  F --> G[Group flags and rank evidence]
  G --> H[FastAPI dashboard]
  H --> I[Markdown report]
```

The model trains on four numeric metrics. For each service, scores below the 2.5th percentile of the training scores trigger a flag. Adjacent flagged windows join one incident unless the gap exceeds 15 minutes. A normal window always ends the group. The [engineering walkthrough](docs/engineering.md) explains the formulas, design choices and failure modes.

## Experiment — when does alert suppression help?

A common way to reduce noise is to wait for two consecutive flagged windows. This repository compares that policy with keeping every flag. The table shows **window-level** results from seed 91. Both scenarios contain 320 observation windows.

| Synthetic scenario | Policy | True positives | False positives | Missed | Precision | Recall |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Sustained incidents | Keep all | 28 | 7 | 0 | 80.0% | 100% |
| Sustained incidents | Require two | 28 | 0 | 0 | 100% | 100% |
| Sustained + short spikes | Keep all | 31 | 7 | 0 | 81.6% | 100% |
| Sustained + short spikes | Require two | 28 | 0 | 3 | 100% | 90.3% |

The second policy removes seven false alarms in this run. It also misses every injected single-window spike. The dashboard keeps all flags so a reviewer can inspect brief events. Three seeds and both scenarios are included in [evaluation.json](docs/evaluation.json). These are deliberately visible synthetic shifts. Production performance remains unmeasured.

## Bring your own data

Use two UTF-8 CSVs. Both files require the same six fields. Extra columns such as `label` are ignored during training and scoring.

```csv
timestamp,service,request_count,error_rate,p95_latency_ms,cpu_pct
2026-01-01T12:00:00Z,search-service,605,0.015,149.2,41.7
```

| Field | Meaning |
| --- | --- |
| `timestamp` | ISO date and time with `Z` or a UTC offset, up to millisecond precision |
| `service` | 1–64 ASCII characters, starting with a letter or digit. Later characters may include `_`, `.` or `-` |
| `request_count` | Integer requests in this window, 0 to 100 billion |
| `error_rate` | Fraction from 0 to 1. Use 0.02 for 2% |
| `p95_latency_ms` | 95th percentile response time in milliseconds, 0 to 1 billion |
| `cpu_pct` | CPU usage from 0 to 100 |

Keep window lengths consistent and use one row per service and timestamp. Each observed service needs at least 40 earlier healthy windows. The app checks timestamps after UTC normalization. Each CSV accepts up to 10,000 rows, 50 services and 2 million characters. The full JSON request limit is 4.1 MB.

## HTTP API

See the [interactive API docs](http://127.0.0.1:8000/docs) while the server is running.

| Endpoint | Result |
| --- | --- |
| `GET /api/health` | Server health |
| `GET /api/demo` | Cached synthetic analysis with evaluation |
| `GET /api/demo-data?dataset=baseline` | Download baseline or choose `observed` |
| `POST /api/analyze` | Analyze CSV strings named `baseline_csv` and `observed_csv` |

```python
from pathlib import Path
import httpx

payload = {name + "_csv": Path("data", name + ".csv").read_text(encoding="utf-8")
           for name in ("baseline", "observed")}
response = httpx.post("http://127.0.0.1:8000/api/analyze", json=payload, timeout=60)
response.raise_for_status()
print(response.json()["summary"])
```

## Tests and reproducibility

Use the virtual environment's Python. On Windows, replace `python` in the commands below with `.\.venv\Scripts\python.exe` when the environment is inactive.

```bash
python -m unittest discover -s tests -v
python -m scripts.evaluate --output docs/evaluation.json
python -m scripts.generate_data
python -m scripts.build_demo
```

The last two commands regenerate the bundled sample files and the offline demo. To rebuild the hosted dashboard locally and serve it at [localhost:8080](http://localhost:8080), run these commands from the project root.

```bash
python -m scripts.build_web
python -m http.server 8080 --bind 127.0.0.1 --directory dist
```

Run the browser model tests with `node --test tests/forest.test.cjs` using Node 22 or newer. The optional browser checks require Chromium.

```bash
python -m pip install playwright
python -m playwright install chromium
python -m scripts.browser_smoke
```

The GitHub Actions workflow runs Python tests on 3.11 and 3.12 and a separate Chromium job. See [the workflow](.github/workflows/ci.yml).

## Scope

TraceMind analyzes batches of telemetry. The hosted version analyzes files on the visitor’s device. The local Python API processes uploads in memory. The exported report includes service names and metrics. Use data you have permission to analyze, and keep private data out of Git. The Python API has no user authentication, tenant isolation or production rate limiting. Keep that server bound to localhost.

The detector identifies unusual patterns. A flagged service can be a downstream symptom. Verify possible causes with traces, logs and recent changes before taking action.
