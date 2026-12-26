"""Market data for Frontier: ticker universe, Yahoo downloads, and the price cache.

Two modes, chosen with the DATA_MODE environment variable:

  live    (default, local)  prices are downloaded from Yahoo when first needed and kept
                            for 30 minutes. If Yahoo fails, the committed snapshot is used.
  cached  (set in Docker)   the whole universe is refreshed at 12:30 and 16:15 US Eastern
                            on weekdays and every visitor is served from memory.
"""
import json
import logging
import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pandas as pd
import yfinance as yf

ROOT          = Path(__file__).resolve().parent
USE_CACHE     = os.environ.get("DATA_MODE", "live").strip().lower() == "cached"
CACHE_DIR     = Path(os.environ.get("CACHE_DIR", ROOT / "cache"))   # runtime, ephemeral on HF
SNAPSHOT_DIR  = ROOT / "data"                                        # committed cold start
HISTORY_START = "2007-01-01"
LIVE_TTL_S    = 30 * 60
_ET           = ZoneInfo("America/New_York")

BENCHMARK   = "^SP500TR"   # total return index, so it matches dividend-adjusted holdings
BENCH_LABEL = "S&P 500 TR"
RF_TICKER   = "^IRX"       # 13-week Treasury bill yield

logging.getLogger("yfinance").setLevel(logging.CRITICAL)
log = logging.getLogger("frontier.data")

SP500_TOP200 = list(dict.fromkeys([
    "AAPL","MSFT","NVDA","AMZN","GOOGL","GOOG","META","TSLA","AVGO","ORCL",
    "BRK-B","JPM","V","MA","BAC","GS","MS","WFC","BLK","SCHW","AXP","SPGI","COF","USB","PGR",
    "LLY","UNH","JNJ","ABBV","MRK","TMO","ABT","DHR","ISRG","BSX","SYK","VRTX","REGN","BMY",
    "GILD","CI","ELV","HCA","COST","WMT","PG","KO","PEP","MCD","NKE","SBUX","TGT","HD","LOW",
    "TJX","MO","PM","CL","EL","KHC","GIS","HSY","GE","CAT","HON","UNP","RTX","LMT","BA","DE",
    "GEV","ETN","EMR","ITW","MMM","FDX","UPS","CSX","NSC","WM","ROK","PH",
    "XOM","CVX","COP","SLB","EOG","MPC","PSX","VLO","OXY","HAL",
    "AMD","INTC","QCOM","TXN","AMAT","LRCX","KLAC","MU","MRVL","ADI","CDNS","SNPS","ANSS",
    "FTNT","PANW","CRWD","ZS","ANET","CSCO","IBM","HPQ","DELL","STX","WDC","KEYS",
    "CRM","NOW","INTU","ADBE","ADSK","WDAY","VEEV","DDOG","SNOW","PLTR","APP","TEAM",
    "HUBS","ZM","OKTA","SPLK","MCHP","MPWR","SWKS","QRVO","ON","ENPH",
    "AMT","PLD","EQIX","CCI","PSA","O","SPG","WELL","DLR","EXR","AVB","EQR","VTR","NXT",
    "NEE","DUK","SO","AEP","EXC","XEL","PCG","SRE","ED","ETR",
    "LIN","APD","SHW","ECL","NEM","FCX","NUE","VMC","MLM","DOW","DD","PPG","IFF",
    "ZBH","BDX","BAX","CAH","MCK","ABC","CVS","HUM","MOH","CNC",
    "NFLX","DIS","CMCSA","T","VZ","TMUS","EA","TTWO","WBD","FOXA","FOX",
    "BKNG","ABNB","MAR","HLT","RCL","CCL","GM","F","APTV","RL","TPR","VFC",
    "CME","ICE","MCO","MSCI","FIS","FISV","PYPL","SQ","COIN",
]))

NAME_MAP = {
    "AAPL":"Apple Inc.","MSFT":"Microsoft Corp.","NVDA":"NVIDIA Corp.",
    "AMZN":"Amazon.com Inc.","GOOGL":"Alphabet (Class A)","GOOG":"Alphabet (Class C)",
    "META":"Meta Platforms","TSLA":"Tesla Inc.","AVGO":"Broadcom Inc.","ORCL":"Oracle Corp.",
    "BRK-B":"Berkshire Hathaway B","JPM":"JPMorgan Chase","V":"Visa Inc.","MA":"Mastercard",
    "BAC":"Bank of America","GS":"Goldman Sachs","MS":"Morgan Stanley","WFC":"Wells Fargo",
    "BLK":"BlackRock","SCHW":"Charles Schwab","AXP":"American Express","SPGI":"S&P Global",
    "COF":"Capital One","USB":"U.S. Bancorp","PGR":"Progressive Corp.",
    "LLY":"Eli Lilly","UNH":"UnitedHealth Group","JNJ":"Johnson & Johnson",
    "ABBV":"AbbVie Inc.","MRK":"Merck & Co.","TMO":"Thermo Fisher Scientific",
    "ABT":"Abbott Laboratories","DHR":"Danaher Corp.","ISRG":"Intuitive Surgical",
    "BSX":"Boston Scientific","SYK":"Stryker Corp.","VRTX":"Vertex Pharmaceuticals",
    "REGN":"Regeneron","BMY":"Bristol-Myers Squibb","GILD":"Gilead Sciences",
    "CI":"Cigna Group","ELV":"Elevance Health","HCA":"HCA Healthcare",
    "COST":"Costco Wholesale","WMT":"Walmart Inc.","PG":"Procter & Gamble",
    "KO":"Coca-Cola Co.","PEP":"PepsiCo Inc.","MCD":"McDonald\'s Corp.",
    "NKE":"Nike Inc.","SBUX":"Starbucks Corp.","TGT":"Target Corp.",
    "HD":"Home Depot","LOW":"Lowe\'s Companies","TJX":"TJX Companies",
    "MO":"Altria Group","PM":"Philip Morris International","CL":"Colgate-Palmolive",
    "EL":"Estee Lauder","KHC":"Kraft Heinz","GIS":"General Mills","HSY":"Hershey Co.",
    "GE":"GE Aerospace","CAT":"Caterpillar Inc.","HON":"Honeywell International",
    "UNP":"Union Pacific","RTX":"RTX Corp.","LMT":"Lockheed Martin","BA":"Boeing Co.",
    "DE":"Deere & Co.","GEV":"GE Vernova","ETN":"Eaton Corp.","EMR":"Emerson Electric",
    "ITW":"Illinois Tool Works","MMM":"3M Co.","FDX":"FedEx Corp.",
    "UPS":"United Parcel Service","CSX":"CSX Corp.","NSC":"Norfolk Southern",
    "WM":"Waste Management","ROK":"Rockwell Automation","PH":"Parker-Hannifin",
    "XOM":"Exxon Mobil","CVX":"Chevron Corp.","COP":"ConocoPhillips","SLB":"SLB",
    "EOG":"EOG Resources","MPC":"Marathon Petroleum","PSX":"Phillips 66",
    "VLO":"Valero Energy","OXY":"Occidental Petroleum","HAL":"Halliburton",
    "AMD":"Advanced Micro Devices","INTC":"Intel Corp.","QCOM":"Qualcomm Inc.",
    "TXN":"Texas Instruments","AMAT":"Applied Materials","LRCX":"Lam Research",
    "KLAC":"KLA Corp.","MU":"Micron Technology","MRVL":"Marvell Technology",
    "ADI":"Analog Devices","CDNS":"Cadence Design Systems","SNPS":"Synopsys Inc.",
    "ANSS":"Ansys Inc.","FTNT":"Fortinet","PANW":"Palo Alto Networks",
    "CRWD":"CrowdStrike","ZS":"Zscaler","ANET":"Arista Networks",
    "CSCO":"Cisco Systems","IBM":"IBM Corp.","HPQ":"HP Inc.",
    "DELL":"Dell Technologies","STX":"Seagate Technology","WDC":"Western Digital",
    "KEYS":"Keysight Technologies","CRM":"Salesforce Inc.","NOW":"ServiceNow",
    "INTU":"Intuit Inc.","ADBE":"Adobe Inc.","ADSK":"Autodesk","WDAY":"Workday Inc.",
    "VEEV":"Veeva Systems","DDOG":"Datadog Inc.","SNOW":"Snowflake","PLTR":"Palantir Technologies",
    "APP":"AppLovin Corp.","TEAM":"Atlassian Corp.","HUBS":"HubSpot Inc.",
    "ZM":"Zoom Video Communications","OKTA":"Okta Inc.","SPLK":"Splunk Inc.",
    "MCHP":"Microchip Technology","MPWR":"Monolithic Power Systems",
    "SWKS":"Skyworks Solutions","QRVO":"Qorvo Inc.","ON":"ON Semiconductor","ENPH":"Enphase Energy",
    "AMT":"American Tower","PLD":"Prologis","EQIX":"Equinix","CCI":"Crown Castle",
    "PSA":"Public Storage","O":"Realty Income","SPG":"Simon Property Group",
    "WELL":"Welltower","DLR":"Digital Realty","EXR":"Extra Space Storage",
    "AVB":"AvalonBay Communities","EQR":"Equity Residential","VTR":"Ventas Inc.","NXT":"Nextracker",
    "NEE":"NextEra Energy","DUK":"Duke Energy","SO":"Southern Co.",
    "AEP":"American Electric Power","EXC":"Exelon Corp.","XEL":"Xcel Energy",
    "PCG":"PG&E Corp.","SRE":"Sempra Energy","ED":"Consolidated Edison","ETR":"Entergy Corp.",
    "LIN":"Linde plc","APD":"Air Products & Chemicals","SHW":"Sherwin-Williams",
    "ECL":"Ecolab Inc.","NEM":"Newmont Corp.","FCX":"Freeport-McMoRan","NUE":"Nucor Corp.",
    "VMC":"Vulcan Materials","MLM":"Martin Marietta Materials","DOW":"Dow Inc.",
    "DD":"DuPont de Nemours","PPG":"PPG Industries","IFF":"International Flavors & Fragrances",
    "ZBH":"Zimmer Biomet","BDX":"Becton Dickinson","BAX":"Baxter International",
    "CAH":"Cardinal Health","MCK":"McKesson Corp.","ABC":"AmerisourceBergen",
    "CVS":"CVS Health Corp.","HUM":"Humana Inc.","MOH":"Molina Healthcare","CNC":"Centene Corp.",
    "NFLX":"Netflix Inc.","DIS":"Walt Disney Co.","CMCSA":"Comcast Corp.",
    "T":"AT&T Inc.","VZ":"Verizon Communications","TMUS":"T-Mobile US",
    "EA":"Electronic Arts","TTWO":"Take-Two Interactive","WBD":"Warner Bros. Discovery",
    "FOXA":"Fox Corp. Class A","FOX":"Fox Corp. Class B","BKNG":"Booking Holdings",
    "ABNB":"Airbnb Inc.","MAR":"Marriott International","HLT":"Hilton Worldwide",
    "RCL":"Royal Caribbean Group","CCL":"Carnival Corp.","GM":"General Motors",
    "F":"Ford Motor Co.","APTV":"Aptiv plc","RL":"Ralph Lauren Corp.",
    "TPR":"Tapestry Inc.","VFC":"VF Corp.","CME":"CME Group","ICE":"Intercontinental Exchange",
    "MCO":"Moody\'s Corp.","MSCI":"MSCI Inc.","FIS":"Fidelity National Info Services",
    "FISV":"Fiserv Inc.","PYPL":"PayPal Holdings","SQ":"Block Inc.","COIN":"Coinbase Global",
}

def get_display_name(t):
    return NAME_MAP.get(t, t)


def universe():
    return list(dict.fromkeys(list(SP500_TOP200) + [BENCHMARK, RF_TICKER]))


class _Cache:
    def __init__(self):
        self.closes = {}          # {ticker: pd.Series indexed by date}
        self.meta = {}            # {ticker: {sector, country, currency, name}}
        self.fetched = {}         # {ticker: monotonic time of last live download}
        self.lock = threading.Lock()


CACHE = _Cache()


def _frame_to_closes(df):
    out = {}
    for t in df.columns:
        s = df[t].dropna()
        if not s.empty:
            s.name = t
            out[t] = s
    return out


def write_cache(closes, meta, directory):
    directory = Path(directory)
    directory.mkdir(parents=True, exist_ok=True)
    frame = pd.concat(closes, axis=1) if closes else pd.DataFrame()
    frame.index = pd.to_datetime(frame.index)
    frame.to_parquet(directory / "prices.parquet")
    (directory / "meta.json").write_text(json.dumps(meta))


def read_cache(directory):
    path = Path(directory) / "prices.parquet"
    if not path.exists():
        return {}, {}
    frame = pd.read_parquet(path)
    frame.index = pd.to_datetime(frame.index)
    meta_path = Path(directory) / "meta.json"
    meta = json.loads(meta_path.read_text()) if meta_path.exists() else {}
    return _frame_to_closes(frame), meta


def download_closes(tickers):
    """Download long-history closes for the universe as {ticker: Series}."""
    raw = yf.download(tickers, start=HISTORY_START, auto_adjust=True,
                      progress=False, threads=True)
    if raw is None or raw.empty:
        return {}
    if isinstance(raw.columns, pd.MultiIndex):
        if "Close" not in raw.columns.get_level_values(0):
            return {}
        cls = raw["Close"]
    else:
        if "Close" not in raw.columns:
            return {}
        cls = raw[["Close"]].copy()
        cls.columns = [tickers[0]]
    return _frame_to_closes(cls)


def _unknown_meta(ticker):
    return {"sector": "Unknown", "country": "Unknown", "currency": "USD",
            "name": get_display_name(ticker)}


def download_meta(ticker):
    try:
        info = yf.Ticker(ticker).info
        return ticker, {
            "sector":   info.get("sector") or "Unknown",
            "country":  info.get("country") or "Unknown",
            "currency": info.get("currency") or "USD",
            "name":     info.get("longName") or get_display_name(ticker),
        }
    except Exception:
        return ticker, _unknown_meta(ticker)


def _merge(closes, meta):
    """Merge a refresh into the cache without losing anything already known.

    Yahoo often answers a cloud server for some tickers and blocks others. Replacing the
    whole cache would drop the blocked ones, or overwrite a known sector with "Unknown".
    """
    with CACHE.lock:
        CACHE.closes = {**CACHE.closes, **closes}
        merged = dict(CACHE.meta)
        for ticker, m in meta.items():
            if m.get("sector", "Unknown") != "Unknown" or ticker not in merged:
                merged[ticker] = m
        CACHE.meta = merged


def refresh_all():
    """Refresh the whole universe. Any failure keeps the last good data."""
    try:
        closes = download_closes(universe())
    except Exception as exc:
        log.warning("price refresh failed (%s); keeping last good data", exc)
        return False
    if not closes:
        log.warning("price refresh returned nothing; keeping last good data")
        return False
    meta = {}
    with ThreadPoolExecutor(max_workers=6) as pool:
        jobs = [pool.submit(download_meta, t) for t in SP500_TOP200 if t in closes]
        for job in as_completed(jobs):
            ticker, m = job.result()
            meta[ticker] = m
    _merge(closes, meta)
    try:
        write_cache(CACHE.closes, CACHE.meta, CACHE_DIR)
    except OSError as exc:
        log.warning("could not write the runtime cache (%s)", exc)
    log.info("refreshed %d tickers", len(closes))
    return True


def ensure_live(tickers):
    """Live mode only: download any requested ticker whose copy is older than 30 minutes."""
    if USE_CACHE:
        return
    now = time.monotonic()
    wanted = [t for t in dict.fromkeys(list(tickers) + [BENCHMARK, RF_TICKER])
              if now - CACHE.fetched.get(t, -1e12) > LIVE_TTL_S]
    if not wanted:
        return
    # Mark first, so a failed download is retried after the TTL and not on every request.
    for t in wanted:
        CACHE.fetched[t] = now
    try:
        closes = download_closes(wanted)
    except Exception as exc:
        log.warning("live download failed (%s); using stored prices", exc)
        return
    need_meta = [t for t in closes if t not in (BENCHMARK, RF_TICKER)
                 and CACHE.meta.get(t, {}).get("sector", "Unknown") == "Unknown"]
    _merge(closes, dict(download_meta(t) for t in need_meta))


def expire_live():
    CACHE.fetched.clear()


def get_closes(tickers, start=None, end=None):
    """{ticker: Series} for the requested tickers, optionally cut to a date range."""
    with CACHE.lock:
        found = {t: CACHE.closes[t] for t in tickers if t in CACHE.closes}
    if start is None and end is None:
        return found
    return {t: s[(s.index >= pd.Timestamp(start)) & (s.index <= pd.Timestamp(end))]
            for t, s in found.items()}


def get_meta(ticker):
    with CACHE.lock:
        return dict(CACHE.meta.get(ticker) or _unknown_meta(ticker))


def available_tickers():
    """Tickers that actually have prices. Renamed or delisted names drop out here."""
    with CACHE.lock:
        return [t for t in SP500_TOP200 if t in CACHE.closes]


def as_of():
    with CACHE.lock:
        bench = CACHE.closes.get(BENCHMARK)
    return None if bench is None or bench.empty else bench.index[-1].strftime("%Y-%m-%d")


def seconds_to_next_run(now=None):
    """Seconds until the next refresh: 12:30 and 16:15 ET on weekdays."""
    now = now or datetime.now(_ET)
    runs = []
    for add_days in range(0, 5):
        day = now + timedelta(days=add_days)
        if day.weekday() >= 5:
            continue
        for hh, mm in ((12, 30), (16, 15)):
            run = day.replace(hour=hh, minute=mm, second=0, microsecond=0)
            if run > now:
                runs.append(run)
    return max(30.0, (min(runs) - now).total_seconds())


def _scheduler():
    while True:
        try:
            time.sleep(seconds_to_next_run())
            refresh_all()
        except Exception as exc:
            log.warning("scheduler error (%s); retrying in 5 minutes", exc)
            time.sleep(300)


def start():
    """Load stored prices, then (cached mode) refresh now and keep the schedule running."""
    closes, meta = read_cache(SNAPSHOT_DIR)
    if USE_CACHE:
        newer, newer_meta = read_cache(CACHE_DIR)
        closes, meta = {**closes, **newer}, {**meta, **newer_meta}
    with CACHE.lock:
        CACHE.closes, CACHE.meta = closes, meta
    log.info("loaded %d tickers from disk", len(closes))
    if USE_CACHE and os.environ.get("FRONTIER_NO_REFRESH") != "1":
        threading.Thread(target=refresh_all, daemon=True).start()
        threading.Thread(target=_scheduler, daemon=True).start()
