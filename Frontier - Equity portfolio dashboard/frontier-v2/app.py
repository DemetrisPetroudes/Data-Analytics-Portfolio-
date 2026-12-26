"""Frontier: S&P 500 portfolio analytics. FastAPI serves the models and the web page.

    python app.py            run locally and open the browser
    uvicorn app:app          run as a server (this is what the Docker image does)

Interactive API documentation is served at /docs.
"""
import logging
import mimetypes
import os
import threading
import webbrowser
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

import market_data as md
import quant

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
STATIC = Path(__file__).resolve().parent / "static"

# Some Windows machines register .js as text/plain, and browsers then refuse to run modules.
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("font/woff2", ".woff2")

# What a first-time visitor sees. Edit freely; visitors' own portfolios stay in their browser.
SAMPLE_PORTFOLIO = {
    "AAPL": 8.55, "MSFT": 8.55, "NVDA": 8.55, "AVGO": 8.55, "JPM": 6.84, "GS": 6.84,
    "BLK": 6.84, "LLY": 6.84, "ABT": 4.27, "ISRG": 4.27, "ELV": 4.27, "WMT": 5.13,
    "SBUX": 5.13, "HD": 5.13, "PM": 5.13, "MO": 5.13,
}


@asynccontextmanager
async def lifespan(_app):
    md.start()
    yield


app = FastAPI(title="Frontier", version="2.0", lifespan=lifespan,
              description="Portfolio analytics for S&P 500 large caps.")
app.add_middleware(GZipMiddleware, minimum_size=1024)

# A 200,000-path forecast uses most of a gigabyte. One at a time keeps the free tier alive.
_forecast_slot = threading.Semaphore(1)


class Portfolio(BaseModel):
    weights: dict[str, float] = Field(min_length=1, max_length=250, examples=[{"AAPL": 60, "JPM": 40}])
    total_value: float = Field(100_000, gt=0, le=1e12)

    def checked(self):
        known = set(md.SP500_TOP200)
        unknown = [t for t in self.weights if t not in known]
        if unknown:
            raise ValueError(f"Not in the supported list: {', '.join(unknown)[:80]}.")
        weights = {t: w for t, w in self.weights.items() if 0 < w <= 1e6}
        if not weights:
            raise ValueError("Give at least one holding a weight above zero.")
        md.ensure_live(weights)
        return weights


class OptimiseRequest(Portfolio):
    objective: Literal["sharpe", "min_vol", "sortino"] = "sharpe"
    min_weight: float = Field(1, ge=0, le=20, description="Per cent")
    max_weight: float = Field(40, ge=5, le=100, description="Per cent")
    exclude: list[str] = []


class ForecastRequest(Portfolio):
    horizon: int = Field(252, ge=21, le=1260, description="Trading days")
    paths: int = Field(50_000, ge=10_000, le=200_000)
    band: Literal["5_95", "10_90", "25_75"] = "5_95"
    seed: int | None = None


@app.middleware("http")
async def stamp_price_date(request: Request, call_next):
    """Tell the page how fresh prices are; in live mode they can be newer than at page load."""
    response = await call_next(request)
    if request.url.path.startswith("/api/") and md.as_of():
        response.headers["X-Prices-To"] = md.as_of()
    return response


@app.exception_handler(ValueError)
def bad_input(_request: Request, exc: ValueError):
    return JSONResponse({"detail": str(exc)}, status_code=422)


@app.get("/api/setup")
def setup():
    """Universe, default portfolio, risk modes and data date: all the page needs to start."""
    return {
        "universe": [{"ticker": t, "name": md.get_display_name(t), "sector": md.get_meta(t)["sector"]}
                     for t in md.available_tickers()],
        "sample": SAMPLE_PORTFOLIO,
        "risk_modes": quant.RISK_MODES,
        "benchmark": md.BENCH_LABEL,
        "as_of": md.as_of(),
        "live": not md.USE_CACHE,
    }


@app.post("/api/analyse")
def analyse(req: Portfolio):
    """Backtest, risk metrics and per-holding detail for 6M, 1Y and 3Y windows."""
    return quant.analyse(req.checked(), req.total_value)


@app.post("/api/optimise")
def optimise(req: OptimiseRequest):
    """Optimal weights, the solved efficient frontier and 10,000 random portfolios."""
    return quant.optimise(req.checked(), req.objective, req.min_weight / 100,
                          req.max_weight / 100, req.exclude)


@app.post("/api/forecast")
def forecast(req: ForecastRequest):
    """GARCH(1,1) Monte Carlo with Student-t shocks."""
    weights = req.checked()
    lo, hi = (int(x) for x in req.band.split("_"))
    if not _forecast_slot.acquire(timeout=60):
        raise HTTPException(503, "Another large simulation is running. Try again in a moment.")
    try:
        return quant.forecast(weights, req.horizon, req.paths, (lo, hi), req.total_value, req.seed)
    finally:
        _forecast_slot.release()


@app.post("/api/stress")
def stress(req: Portfolio):
    """The current weights replayed through seven historical selloffs."""
    return quant.stress(req.checked())


@app.post("/api/reload")
def reload_prices():
    """Live mode only: forget downloaded prices so the next request fetches fresh ones."""
    if md.USE_CACHE:
        raise HTTPException(409, "Prices refresh on a schedule here.")
    md.expire_live()
    return {"ok": True}


@app.get("/", include_in_schema=False)
def index():
    return FileResponse(STATIC / "index.html", headers={"Cache-Control": "no-cache"})


app.mount("/static", StaticFiles(directory=STATIC), name="static")


if __name__ == "__main__":
    import uvicorn
    port = int(os.environ.get("PORT", 8050))
    threading.Timer(1.5, lambda: webbrowser.open_new(f"http://127.0.0.1:{port}/")).start()
    uvicorn.run(app, host="127.0.0.1", port=port)
