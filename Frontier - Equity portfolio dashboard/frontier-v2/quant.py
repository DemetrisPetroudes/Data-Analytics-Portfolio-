"""The models behind Frontier. Pure functions: prices and weights in, plain dicts out.

Nothing here knows about the web. The estimators (metrics, GARCH, Ledoit-Wolf, shrunk
means, SLSQP optimiser, variance-path Monte Carlo) are carried over unchanged from the
Dash version of the app; tests/test_quant.py pins them to that version's numbers.
"""
import warnings

import numpy as np
import pandas as pd
from arch import arch_model
from scipy.optimize import minimize
from sklearn.covariance import LedoitWolf

import market_data as md
from market_data import BENCH_LABEL, BENCHMARK, RF_TICKER

warnings.filterwarnings("ignore")

PERIOD_DAYS = 1096        # estimation window: 36 months of daily data
T_DOF       = 5           # Student-t degrees of freedom for Monte Carlo shocks
N_CLOUD     = 10_000      # random long-only portfolios behind the frontier
N_FRONTIER  = 60          # solved portfolios along the frontier
MEM_BUDGET  = 180_000_000 # Monte Carlo path matrix cap, about 720 MB of float32

# The Dash version rebased its charts to 100 at the first *return*, which silently dropped
# that day: the chart ended about one point away from the headline figure, and stress
# totals missed the first session. False starts at 100 the day before. True restores the
# old behaviour.
LEGACY_REBASE = False

RISK_MODES = {
    "Ultra-Defensive":  dict(beta=0.40, sharpe=0.60, max_dd=0.08, vol=0.06, calmar=0.50, var95=0.010),
    "Defensive":        dict(beta=0.60, sharpe=0.80, max_dd=0.12, vol=0.09, calmar=0.65, var95=0.015),
    "Moderate":         dict(beta=0.90, sharpe=1.20, max_dd=0.15, vol=0.12, calmar=0.80, var95=0.020),
    "Balanced Growth":  dict(beta=1.10, sharpe=1.40, max_dd=0.20, vol=0.16, calmar=0.90, var95=0.025),
    "Aggressive":       dict(beta=1.40, sharpe=1.60, max_dd=0.28, vol=0.22, calmar=1.00, var95=0.035),
    "Ultra-Aggressive": dict(beta=1.80, sharpe=1.80, max_dd=0.40, vol=0.35, calmar=1.10, var95=0.050),
}

SCENARIOS = {
    "gfc":       ("2008-09-01", "2009-03-31", "2008 - Global Financial Crisis"),
    "flash2010": ("2010-04-23", "2010-07-02", "2010 - Flash Crash"),
    "edc":       ("2011-07-01", "2011-10-03", "2011 - European Debt Crisis"),
    "china1516": ("2015-06-01", "2016-02-29", "2015-16 - China Slowdown"),
    "q42018":    ("2018-10-01", "2018-12-31", "2018 - Q4 Rate-Hike Selloff"),
    "covid":     ("2020-02-19", "2020-03-23", "2020 - COVID-19 Crash"),
    "bear2022":  ("2022-01-03", "2022-10-12", "2022 - Rate-Hike Bear Market"),
}

# ── Backtest windows (trading days) ────────────────────────────────────────────
WINDOWS = {"6M": 126, "1Y": 252, "3Y": None}      # None = full 36-month window

def _slice_window(returns, window):
    """Last N trading days of a daily return series ('3Y' = everything)."""
    n = WINDOWS.get(window or "3Y")
    if n is None or returns is None or len(returns) <= n:
        return returns
    return returns.iloc[-n:]


# ── Inputs ─────────────────────────────────────────────────────────────────────
def load_prices(tickers):
    """Trailing 36 months of closes per ticker, plus benchmark and T-bill yield."""
    out = {}
    for t, s in md.get_closes(list(tickers) + [BENCHMARK, RF_TICKER]).items():
        s = s[s.index >= (s.index.max() - pd.Timedelta(days=PERIOD_DAYS))].dropna()
        if len(s) >= 2:
            out[t] = s.round(4)
    return out


def normalise(weights):
    w = {t: float(v) for t, v in weights.items() if float(v) > 0}
    total = sum(w.values())
    return {t: v / total for t, v in w.items()} if total > 0 else {}


def risk_free(prices):
    s = prices.get(RF_TICKER)
    return 0.05 if s is None or s.empty else float(s.iloc[-1]) / 100.0


def _index(returns, base_date):
    """Cumulative index from daily returns, starting at 100 on base_date."""
    cum = (1 + returns).cumprod() * 100
    if LEGACY_REBASE:
        return cum / cum.iloc[0] * 100
    return pd.concat([pd.Series([100.0], index=[base_date]), cum])


def _dates(index):
    return [d.strftime("%Y-%m-%d") for d in index]


def _list(values, digits):
    return [round(float(v), digits) for v in values]


# ── Estimators ─────────────────────────────────────────────────────────────────
def compute_portfolio_returns(weights, price_series_dict):
    frames = {t: price_series_dict[t].rename(t)
              for t, w in weights.items()
              if t in price_series_dict and w > 0}
    if not frames:
        return pd.Series(dtype=float)
    prices_df = pd.concat(frames, axis=1, sort=True).dropna()
    rets = prices_df.pct_change().dropna()
    w_arr = np.array([weights.get(c, 0.0) for c in rets.columns], dtype=float)
    s = w_arr.sum()
    if s > 0:
        w_arr /= s
    return pd.Series(rets.values @ w_arr, index=rets.index)


def compute_metrics(returns, benchmark_returns=None, rf_annual=0.05):
    if returns is None or returns.empty or len(returns) < 5:
        return {}
    rf_d = rf_annual / 252.0
    std_d = returns.std()
    # Geometric (compound) annualization: consistent with the Monte Carlo drift
    # and free of the upward arithmetic-mean bias under volatility.
    n_obs   = len(returns)
    ann_ret = float((1 + returns).prod() ** (252.0 / n_obs) - 1)
    ann_vol = std_d * np.sqrt(252)
    sharpe  = (ann_ret - rf_annual) / ann_vol if ann_vol > 1e-8 else np.nan
    down = returns[returns < 0]
    down_std = down.std() * np.sqrt(252) if len(down) > 1 else np.nan
    sortino  = (ann_ret - rf_annual) / down_std if (down_std and down_std > 1e-8) else np.nan
    cum    = (1 + returns).cumprod()
    max_dd = float((cum / cum.cummax() - 1).min())
    calmar = ann_ret / abs(max_dd) if max_dd != 0 else np.nan
    var95  = float(-np.percentile(returns, 5))
    mask   = returns <= -var95
    cvar95 = float(-returns[mask].mean()) if mask.any() else var95
    beta = beta_raw = corr = ir = te = bench_ar = np.nan
    if benchmark_returns is not None and not benchmark_returns.empty:
        aligned = pd.concat([returns, benchmark_returns], axis=1).dropna()
        if len(aligned) > 5:
            p, b = aligned.iloc[:, 0], aligned.iloc[:, 1]
            bench_ar = float((1 + b).prod() ** (252.0 / len(b)) - 1)   # geometric
            vb = float(np.var(b))
            beta_raw = float(np.cov(p, b)[0, 1] / vb) if vb > 1e-12 else np.nan
            # Blume adjustment: shrink the sample beta toward 1 to counter the
            # estimation noise of daily-frequency betas.
            beta = 0.67 * beta_raw + 0.33 if not np.isnan(beta_raw) else np.nan
            corr = float(np.corrcoef(p, b)[0, 1])
            diff = p - b
            te   = diff.std() * np.sqrt(252)
            ir   = (ann_ret - bench_ar) / te if te > 1e-8 else np.nan
    gains  = returns[returns > rf_d].sum()
    losses = abs(returns[returns < rf_d].sum())
    omega  = gains / losses if losses > 1e-8 else np.nan
    return {
        "ann_return":    round(ann_ret,  4),
        "ann_vol":       round(ann_vol,  4),
        "sharpe":        None if np.isnan(sharpe)  else round(sharpe,   4),
        "sortino":       None if np.isnan(sortino) else round(sortino,  4),
        "max_drawdown":  round(max_dd,   4),
        "calmar":        None if np.isnan(calmar)  else round(calmar,   4),
        "var95":         round(var95,    4),
        "cvar95":        round(cvar95,   4),
        "beta":          None if np.isnan(beta)     else round(beta,     4),
        "beta_raw":      None if np.isnan(beta_raw) else round(beta_raw, 4),
        "correlation":   None if np.isnan(corr)    else round(corr,     4),
        "info_ratio":    None if np.isnan(ir)       else round(ir,      4),
        "tracking_err":  None if np.isnan(te)       else round(te,      4),
        "omega":         None if np.isnan(omega)   else round(omega,    4),
        "bench_ann_ret": None if np.isnan(bench_ar) else round(bench_ar,4),
    }


def fit_garch_vol(returns_series):
    try:
        m = arch_model(returns_series * 100, vol="Garch", p=1, q=1, rescale=False)
        res = m.fit(disp="off", show_warning=False)
        fc = res.forecast(horizon=1, reindex=False)
        daily_var = float(fc.variance.iloc[-1, 0]) / 10_000
        return float(np.sqrt(max(daily_var, 1e-10) * 252))
    except Exception:
        return float(returns_series.std() * np.sqrt(252))


def fit_garch_params(returns_series):
    """GARCH(1,1) parameters for variance-path simulation.

    Returns (omega, alpha, beta, sigma2_0) in DAILY DECIMAL variance units, or
    None when the fit fails or is non-stationary (alpha + beta >= 1), in which
    case the caller falls back to constant-volatility GBM. Simulating the
    variance path (rather than using one point forecast) preserves what GARCH
    actually models: volatility clustering and mean reversion in variance.
    """
    try:
        m = arch_model(returns_series * 100, vol="Garch", p=1, q=1, rescale=False)
        res = m.fit(disp="off", show_warning=False)
        p = res.params
        omega = float(p["omega"]) / 10_000          # percent^2 -> decimal^2
        alpha = float(p["alpha[1]"])
        beta  = float(p["beta[1]"])
        fc    = res.forecast(horizon=1, reindex=False)
        s2_0  = float(fc.variance.iloc[-1, 0]) / 10_000
        vals  = np.array([omega, alpha, beta, s2_0])
        if not np.isfinite(vals).all():
            return None
        if omega <= 0 or alpha < 0 or beta < 0 or alpha + beta >= 0.999 or s2_0 <= 0:
            return None
        return omega, alpha, beta, s2_0
    except Exception:
        return None


def shrunk_cov(R):
    """Ledoit-Wolf shrinkage estimator of the daily covariance matrix."""
    return LedoitWolf().fit(R).covariance_


def shrink_mean(mu_hist, intensity=0.5):
    """James-Stein style shrinkage of mean returns toward the cross-sectional mean."""
    mu = np.asarray(mu_hist, dtype=float)
    return (1 - intensity) * mu + intensity * float(np.mean(mu))


# ── Performance ────────────────────────────────────────────────────────────────
def _trailing(s, n):
    """Trailing return over the last n trading days, or None if history is short."""
    if len(s) <= n:
        return None
    base = float(s.iloc[-(n + 1)])
    return round(float(s.iloc[-1]) / base - 1, 6) if base > 0 else None


def _position_row(ticker, weight, prices, bench, bench_r, total_value):
    meta = md.get_meta(ticker)
    row = {"ticker": ticker, "name": md.get_display_name(ticker), "sector": meta["sector"],
           "country": meta["country"], "weight": weight, "value": weight * total_value}
    s = prices.get(ticker)
    if s is None:
        return row
    r = s.pct_change().dropna()
    if bench is not None:       # the benchmark between the same two dates, for a fair comparison
        for key, n in (("m6", 126), ("y1", 252), ("y3", len(s) - 1)):
            b = bench.asof(s.index[-(n + 1)]) if len(s) > n else np.nan
            row["bench_" + key] = float(bench.iloc[-1] / b - 1) if b == b and b > 0 else None
    row.update(price=float(s.iloc[-1]), day=float(s.iloc[-1] / s.iloc[-2] - 1),
               m1=_trailing(s, 21), m6=_trailing(s, 126), y1=_trailing(s, 252),
               y3=float(s.iloc[-1] / s.iloc[0] - 1))
    if len(r) > 20:
        row["vol"] = float(r.std() * np.sqrt(252))
        both = pd.concat([r, bench_r], axis=1).dropna() if bench_r is not None else []
        if len(both) > 20:
            var_b = float(np.var(both.iloc[:, 1]))
            if var_b > 1e-12:
                raw = float(np.cov(both.iloc[:, 0], both.iloc[:, 1])[0, 1] / var_b)
                row["beta"] = 0.67 * raw + 0.33
    return row


def _stopped_by(weights, prices):
    """The holding whose prices end well before the benchmark's, if any (delisted or blocked)."""
    bench = prices.get(BENCHMARK)
    held = [t for t in weights if t in prices]
    if bench is None or not held:
        return None
    t = min(held, key=lambda t: prices[t].index[-1])
    last = prices[t].index[-1]
    return {"ticker": t, "to": last.strftime("%Y-%m-%d")} if (bench.index[-1] - last).days > 7 else None


def analyse(weights, total_value):
    """Everything the Performance view shows, for all three backtest windows at once."""
    weights = normalise(weights)
    prices = load_prices(weights)
    missing = [t for t in weights if t not in prices]
    rets = compute_portfolio_returns(weights, prices)
    if len(rets) < 5:
        raise ValueError("Not enough shared price history for these holdings.")
    bench = prices.get(BENCHMARK)
    bench_r = None if bench is None else bench.pct_change().dropna()
    first_day = max(prices[t].index[0] for t in weights if t in prices)

    windows = {}
    for key in WINDOWS:
        r = _slice_window(rets, key)
        cut = len(rets) - len(r)
        base = first_day if cut == 0 else rets.index[cut - 1]
        idx = _index(r, base)
        out = {"dates": _dates(idx.index), "portfolio": _list(idx, 3),
               "total": float((1 + r).prod() - 1), "vol": float(r.std() * np.sqrt(252))}
        if bench_r is not None:
            b = bench_r.reindex(r.index).dropna()
            if len(b) > 5:
                bi = _index(b, base).reindex(idx.index).ffill()
                out["benchmark"] = _list(bi, 3)
                out["bench_total"] = float((1 + b).prod() - 1)
        windows[key] = out

    # The shortest history decides the shared window. Say so when a holding cuts it.
    youngest = max((t for t in weights if t in prices), key=lambda t: prices[t].index[0])
    oldest = min(prices[t].index[0] for t in weights if t in prices)
    limited = None
    if (prices[youngest].index[0] - oldest).days > 10:
        limited = {"ticker": youngest, "from": prices[youngest].index[0].strftime("%Y-%m-%d")}

    return {
        "as_of": rets.index[-1].strftime("%Y-%m-%d"),
        "day": float(rets.iloc[-1]),
        "windows": windows,
        "metrics": compute_metrics(rets, bench_r, risk_free(prices)),
        "risk_free": risk_free(prices),
        "positions": [_position_row(t, w, prices, bench, bench_r, total_value)
                      for t, w in weights.items()],
        "missing": missing,
        "stopped_by": _stopped_by(weights, prices),
        "limited_by": limited,
    }


# ── Optimiser ──────────────────────────────────────────────────────────────────
def optimise(weights, objective="sharpe", min_w=0.01, max_w=0.40, exclude=(), seed=None):
    """Mean-variance optimum, the solved frontier, and the cloud of random portfolios."""
    weights = normalise(weights)
    prices = load_prices(weights)
    usable = {t: prices[t] for t in weights if t in prices and len(prices[t]) > 30}
    if len(usable) < 2:
        raise ValueError("The optimiser needs at least two holdings with price data.")
    frame = pd.DataFrame(usable).dropna().pct_change().dropna()
    if len(frame) < 30:
        raise ValueError("Not enough shared price history to optimise these holdings.")
    tickers, R = list(frame.columns), frame.values
    n, rf = len(tickers), risk_free(prices)

    excluded = set(exclude) & set(tickers)
    n_active = n - len(excluded)
    if n_active < 2:
        raise ValueError("Leave at least two holdings in the optimisation.")
    if max_w * n_active < 1 - 1e-9:
        raise ValueError(f"A {max_w:.0%} cap on {n_active} holdings cannot reach 100%. "
                         f"Raise the maximum to at least {np.ceil(100 / n_active):.0f}%.")
    if min_w > max_w:
        raise ValueError("The minimum weight is above the maximum.")
    floor_relaxed = min_w * n_active > 1
    if floor_relaxed:
        min_w = 0.5 / n_active
    bounds = [(0.0, 0.0) if t in excluded else (min_w, max_w) for t in tickers]
    x0 = np.array([0.0 if t in excluded else 1.0 / n_active for t in tickers])
    fully_invested = {"type": "eq", "fun": lambda w: float(w.sum()) - 1.0}

    # Ledoit-Wolf covariance and shrunk means steady the optimiser against estimation error.
    Sigma = shrunk_cov(R)
    mu = shrink_mean(R.mean(axis=0), 0.5)

    def ann(w):
        return (1 + float(mu @ w)) ** 252 - 1, np.sqrt(max(float(w @ Sigma @ w), 1e-12) * 252)

    def neg_sharpe(w):
        r, v = ann(w)
        return -(r - rf) / max(v, 1e-8)

    def min_vol(w):
        return ann(w)[1]

    def neg_sortino(w):
        pr = R @ w
        d = pr[pr < 0]
        ds = d.std() * np.sqrt(252) if len(d) > 1 else 1e-8
        return -(ann(w)[0] - rf) / max(ds, 1e-8)

    goal = {"sharpe": neg_sharpe, "min_vol": min_vol, "sortino": neg_sortino}[objective]
    res = minimize(goal, x0, method="SLSQP", bounds=bounds, constraints=[fully_invested],
                   options={"maxiter": 1000, "ftol": 1e-9})
    opt = np.maximum(res.x if res.success else x0, 0.0)
    opt /= opt.sum()

    # Random long-only portfolios, scored with the same shrunk estimates.
    W = np.random.default_rng(seed).dirichlet(np.ones(n), size=N_CLOUD)
    for i, (lo, hi) in enumerate(bounds):
        W[:, i] = np.clip(W[:, i], lo, hi)
    W /= np.maximum(W.sum(axis=1, keepdims=True), 1e-8)
    cloud_r = (1 + W @ mu) ** 252 - 1
    cloud_v = np.sqrt(np.maximum(np.einsum("ij,jk,ik->i", W, Sigma, W), 1e-12) * 252)

    bench = prices.get(BENCHMARK)
    bench_r = None
    if bench is not None:
        bench_r = bench.pct_change().dropna().reindex(frame.index).dropna()

    def describe(w):
        r, v = ann(w)
        pr = pd.Series(R @ w, index=frame.index)
        return {"ret": r, "vol": v, "weights": _list(w, 6),
                "metrics": compute_metrics(pr, bench_r, rf)}

    current = np.array([weights[t] for t in tickers])
    return {
        "tickers": tickers, "objective": objective, "risk_free": rf,
        "solved": bool(res.success), "floor_relaxed": floor_relaxed,
        "cloud": {"vol": _list(cloud_v, 5), "ret": _list(cloud_r, 5)},
        "current": describe(current / current.sum()),
        "optimal": describe(opt),
        "frontier": [describe(w) for w in _frontier(mu, Sigma, bounds, x0)],
    }


def _frontier(mu, Sigma, bounds, x0):
    """Minimum-variance portfolios from the lowest-risk one up to the highest return."""
    scale = 1e4     # daily variances are ~1e-4; scaling keeps SLSQP's tolerance meaningful
    invested = {"type": "eq", "fun": lambda w: w.sum() - 1.0, "jac": lambda w: np.ones_like(w)}

    def solve(start, extra=()):
        res = minimize(lambda w: scale * float(w @ Sigma @ w), start,
                       jac=lambda w: 2 * scale * (Sigma @ w), method="SLSQP", bounds=bounds,
                       constraints=[invested, *extra], options={"maxiter": 300, "ftol": 1e-9})
        return res.x if res.success else None

    lowest = solve(x0)
    if lowest is None:
        return []
    # Highest reachable return: fill the best means up to their cap.
    lo = np.array([b[0] for b in bounds])
    hi = np.array([b[1] for b in bounds])
    top, spare = lo.copy(), 1.0 - lo.sum()
    for i in np.argsort(-mu):
        add = min(hi[i] - lo[i], spare)
        top[i] += add
        spare -= add
    points, w = [lowest], lowest
    for target in np.linspace(mu @ lowest, mu @ top, N_FRONTIER)[1:-1]:
        x = solve(w, [{"type": "ineq", "fun": lambda w, t=target: scale * (mu @ w - t),
                       "jac": lambda w: scale * mu}])
        if x is not None:
            w = np.maximum(x, 0.0)
            w = w / w.sum()
            points.append(w)
    return points + [top]


# ── Monte Carlo forecast ───────────────────────────────────────────────────────
def forecast(weights, horizon=252, n_paths=50_000, band=(5, 95), total_value=100_000.0,
             seed=None):
    weights = normalise(weights)
    prices = load_prices(weights)
    weights = normalise({t: w for t, w in weights.items() if t in prices})
    rets = compute_portfolio_returns(weights, prices)
    if len(rets) < 30:
        raise ValueError("Not enough shared price history to simulate these holdings.")

    horizon = max(21, min(int(horizon), 1260))
    n_paths = max(10_000, min(int(n_paths), 200_000))
    paths_used = min(n_paths, max(10_000, MEM_BUDGET // (horizon + 1)))

    # Drift is anchored to the geometric annualised return, so the median path compounds
    # at the same rate the Performance view reports.
    geo = float((1 + rets).prod() ** (252.0 / len(rets)) - 1)
    drift = np.float32(np.log1p(geo) / 252.0)
    garch = fit_garch_params(rets)
    sigma = fit_garch_vol(rets)
    paths = _simulate(np.random.default_rng(seed), paths_used, horizon, drift, garch,
                      np.float32(sigma * np.sqrt(1.0 / 252.0)))

    lo, hi = band
    final = paths[:, -1] / 100.0 - 1.0
    steps = np.unique(np.linspace(0, horizon, min(horizon, 126) + 1).round().astype(int))
    grid = sorted({1, 2, 3, 4, 96, 97, 98, 99, lo, hi, *range(5, 100, 5)})
    quantiles = np.percentile(paths[:, steps], grid, axis=0)
    sample = np.random.default_rng(0).choice(paths_used, 60, replace=False)
    model = {"kind": "constant", "sigma": sigma}
    if garch is not None:
        omega, alpha, beta, s2 = garch
        model = {"kind": "garch", "alpha": alpha, "beta": beta,
                 "now": float(np.sqrt(s2 * 252)),
                 "long_run": float(np.sqrt(omega / (1 - alpha - beta) * 252))}
    return {
        "horizon": horizon, "paths": paths_used, "capped": paths_used < n_paths,
        "band": [lo, hi], "steps": steps.tolist(), "grid": grid,
        "quantiles": [_list(q, 3) for q in quantiles],
        "sample": [_list(paths[i, steps], 2) for i in sample],
        "final_quantiles": _list(np.percentile(paths[:, -1], np.linspace(0, 100, 401)), 3),
        "drift": geo, "model": model, "total_value": total_value,
        "stats": {
            "expected": float(np.mean(final)), "median": float(np.median(final)),
            "bull": float(np.percentile(final, hi)), "bear": float(np.percentile(final, lo)),
            "prob_gain": float((final > 0).mean()),
            "expected_value": total_value * (1 + float(np.mean(final))),
        },
    }


def _simulate(rng, n_paths, horizon, drift, garch, flat_vol, chunk=20_000):
    """Index paths starting at 100. Filled in chunks so temporary buffers stay small."""
    paths = np.empty((n_paths, horizon + 1), dtype=np.float32)
    paths[:, 0] = 100.0
    unit = np.float32(np.sqrt((T_DOF - 2) / T_DOF))    # raw t(v) has variance v/(v-2)
    for s in range(0, n_paths, chunk):
        e = min(s + chunk, n_paths)
        z = rng.standard_t(T_DOF, size=(e - s, horizon)).astype(np.float32) * unit
        if garch is None:
            paths[s:e, 1:] = np.exp(np.cumsum(z * flat_vol + drift, axis=1)) * 100.0
            continue
        # r_t = m + sigma_t z_t ;  sigma2_{t+1} = omega + alpha (sigma_t z_t)^2 + beta sigma2_t
        omega, alpha, beta, s2_0 = (np.float32(v) for v in garch)
        s2 = np.full(e - s, s2_0, dtype=np.float32)
        cum = np.zeros(e - s, dtype=np.float32)
        for t in range(horizon):
            eps = np.sqrt(s2) * z[:, t]
            cum += drift + eps
            paths[s:e, t + 1] = cum
            s2 = omega + alpha * (eps * eps) + beta * s2
        np.exp(paths[s:e, 1:], out=paths[s:e, 1:])
        paths[s:e, 1:] *= 100.0
    return paths


# ── Historical stress replays ──────────────────────────────────────────────────
def stress(weights):
    """Replay the current weights through every historical window."""
    weights = normalise(weights)
    out = []
    for key, (start, end, title) in SCENARIOS.items():
        item = {"key": key, "title": title.split(" - ", 1)[1], "year": title.split(" - ", 1)[0],
                "start": start, "end": end}
        closes = {t: s for t, s in md.get_closes(list(weights) + [BENCHMARK], start, end).items()
                  if not s.dropna().empty}
        held = [t for t in weights if t in closes]
        item["excluded"] = [t for t in weights if t not in closes]
        frame = pd.DataFrame(closes).dropna() if held else pd.DataFrame()
        if len(frame) < 3:
            out.append({**item, "available": False})
            continue
        w = normalise({t: weights[t] for t in held})
        rets = frame.pct_change().dropna()
        idx = _index(sum(rets[t] * w[t] for t in held), frame.index[0])
        item.update(
            available=True, dates=_dates(idx.index), portfolio=_list(idx, 3),
            total=float(idx.iloc[-1] / 100 - 1),
            drawdown=float((idx / idx.cummax() - 1).min()),
            tickers=sorted(({"ticker": t, "name": md.get_display_name(t), "weight": w[t],
                             "ret": float((1 + rets[t]).prod() - 1)} for t in held),
                           key=lambda d: d["ret"]))
        if BENCHMARK in rets:
            b = _index(rets[BENCHMARK], frame.index[0])
            item.update(benchmark=_list(b, 3), bench_total=float(b.iloc[-1] / 100 - 1))
        out.append(item)
    return out
