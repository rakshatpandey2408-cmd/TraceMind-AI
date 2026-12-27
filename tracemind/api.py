"""HTTP interface for the local incident dashboard."""
from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from starlette.types import ASGIApp, Receive, Scope, Send

from . import __version__
from .analyzer import analyze
from .demo import generate_demo, score_demo
from .schema import MAX_CSV_CHARS, TelemetryError, parse_csv

STATIC = Path(__file__).parent / "static"
MAX_REQUEST_BYTES = 4_100_000
app = FastAPI(
    title="TraceMind API", version=__version__,
    description="Find unusual service metrics and group them into incident candidates.",
)


class AnalyzeRequest(BaseModel):
    baseline_csv: str = Field(min_length=1, max_length=MAX_CSV_CHARS)
    observed_csv: str = Field(min_length=1, max_length=MAX_CSV_CHARS)


class BodyLimit:
    """Check bytes before JSON decoding, including chunked requests."""

    def __init__(self, app: ASGIApp):
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send):
        if scope["type"] != "http" or scope["method"] != "POST":
            return await self.app(scope, receive, send)
        request = Request(scope, receive)
        try:
            length = int(request.headers.get("content-length", "0"))
        except ValueError:
            length = -1
        if length < 0:
            return await JSONResponse({"detail": "Invalid content length."}, 400)(scope, receive, send)
        too_large = JSONResponse({"detail": "Request exceeds 4.1 MB."}, 413)
        if length > MAX_REQUEST_BYTES:
            return await too_large(scope, receive, send)
        data = bytearray()
        async for chunk in request.stream():
            if len(data) + len(chunk) > MAX_REQUEST_BYTES:
                return await too_large(scope, receive, send)
            data.extend(chunk)
        # The parser must see the buffered payload exactly once.
        consumed = False

        async def replay():
            nonlocal consumed
            if consumed:
                return await receive()
            consumed = True
            return {"type": "http.request", "body": bytes(data), "more_body": False}

        await self.app(scope, replay, send)


app.add_middleware(BodyLimit)


@app.exception_handler(RequestValidationError)
async def validation_error(request: Request, exc: RequestValidationError):
    # Avoid echoing potentially large CSV input in validation errors.
    return JSONResponse({"detail": "Provide valid parameters and two nonempty CSV strings for uploads."}, 422)


def analyze_csv(baseline_csv: str, observed_csv: str) -> dict:
    return analyze(parse_csv(baseline_csv), parse_csv(observed_csv))


@lru_cache(maxsize=1)
def demo_result() -> dict:
    baseline, observed = generate_demo()
    result = analyze_csv(baseline, observed)
    result["benchmark"] = score_demo(observed, result)
    return result


@app.get("/", include_in_schema=False)
def index():
    return FileResponse(STATIC / "index.html")


@app.get("/api/health")
def health():
    return {"status": "ok"}


@app.get("/api/demo")
def demo():
    return demo_result()


@app.get("/api/demo-data")
def demo_data(dataset: Literal["observed", "baseline"] = "observed"):
    baseline, observed = generate_demo()
    return PlainTextResponse(
        baseline if dataset == "baseline" else observed, media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="{dataset}.csv"'},
    )


@app.post("/api/analyze")
def analyze_upload(payload: AnalyzeRequest):
    try:
        return analyze_csv(payload.baseline_csv, payload.observed_csv)
    except TelemetryError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


app.mount("/static", StaticFiles(directory=STATIC), name="static")
