"""Pins the models to the numbers the Dash version produced on the July 2026 snapshot.

golden.json was recorded by running the original app's own callbacks. If you rebuild the
snapshot in data/, prices move and these tests will fail: that is expected, and
test_invariants still applies.
"""
import json
import re
from pathlib import Path

import pytest

import market_data as md
import quant

GOLD = json.loads((Path(__file__).parent / "golden.json").read_text())
W = GOLD["weights"]
md.start()
pinned = pytest.mark.skipif(md.as_of() != "2026-07-10", reason="snapshot was rebuilt")


def number(text):
    return float(re.sub(r"[^\d.+-]", "", text))


@pytest.fixture
def legacy(monkeypatch):
    monkeypatch.setattr(quant, "LEGACY_REBASE", True)


@pinned
def test_headline_cards_match():
    d = quant.analyse(W, 100_000)
    for key in ("6M", "1Y", "3Y"):
        card, w = GOLD["cards_" + key], d["windows"][key]
        assert f"${100_000 * (1 + w['total']):,.0f}" == card[1]
        assert f"{w['total'] * 100:+.2f}%" == card[2].split(" ")[0]
        assert f"{d['day'] * 100:+.2f}%" == card[4]
        assert f"{w['vol'] * 100:.2f}%" == card[6]


@pinned
def test_charts_match_with_the_old_rebasing(legacy):
    d = quant.analyse(W, 100_000)
    for key in ("6M", "1Y", "3Y"):
        w = d["windows"][key]
        for new, old in zip((w["portfolio"], w["benchmark"]), GOLD["cum_" + key]):
            assert new[::25] + new[-1:] == pytest.approx(old, abs=1e-3)


@pinned
def test_holdings_table_matches():
    rows, cells = quant.analyse(W, 100_000)["positions"], GOLD["positions"]
    for i, r in enumerate(rows):
        old = cells[i * 12:i * 12 + 12]
        new = [r["ticker"], r["name"], f"{r['weight'] * 100:.2f}%", f"${r['value']:,.0f}",
               f"${r['price']:.2f}", f"{r['day'] * 100:+.2f}%"]
        new += [f"{r[k] * 100:+.1f}%" for k in ("m1", "m6", "y1", "y3")]
        new += [f"{r['vol'] * 100:.1f}%", f"{r['beta']:.2f}"]
        assert new == old


@pinned
@pytest.mark.parametrize("objective", ["sharpe", "min_vol", "sortino"])
def test_optimiser_matches(objective):
    d, old = quant.optimise(W, objective, 0.01, 0.40, seed=1), GOLD["opt_" + objective]
    assert dict(zip(d["tickers"], d["optimal"]["weights"])) == pytest.approx(old["weights"], abs=2e-6)
    for point, (vol, ret) in zip((d["current"], d["optimal"]), old["points"]):
        assert (point["vol"] * 100, point["ret"] * 100) == pytest.approx((vol, ret), abs=1e-6)
    keys = ["ann_return", "ann_vol", "sharpe", "sortino", "max_drawdown", "calmar", "var95", "cvar95",
            "beta", "beta_raw", "correlation", "info_ratio", "omega", "bench_ann_ret"]
    for side, table in (("current", old["before"]), ("optimal", old["after"])):
        for key, shown in zip(keys, table[1::2]):
            value = d[side]["metrics"][key]
            assert (f"{value:.2%}" if shown.endswith("%") else f"{value:.4f}") == shown


@pinned
def test_frontier_lies_on_the_old_curve():
    """The new frontier covers a wider range; where the two overlap they must agree."""
    import numpy as np
    pts = quant.optimise(W, seed=1)["frontier"]
    vols, rets = GOLD["opt_sharpe"]["spine"]
    ours = np.interp(rets, [p["ret"] * 100 for p in pts], [p["vol"] * 100 for p in pts])
    inside = np.array(rets) >= pts[0]["ret"] * 100
    assert np.abs(ours - np.array(vols))[inside].max() < 0.05


@pinned
def test_forecast_matches():
    """Same random seed as the recording, so every statistic must agree to the cent."""
    for who, weights in (("current", W), ("optimised", GOLD["opt_sharpe"]["weights"])):
        d, old = quant.forecast(weights, seed=11), GOLD["mc"][who]
        s, shown = d["stats"], old["stats"][1::2]
        new = [f"{s[k] * 100:+.2f}%" for k in ("expected", "median", "bull", "bear")]
        new += [f"{s['prob_gain'] * 100:.1f}%", f"${s['expected_value']:,.0f}"]
        assert [number(x) for x in new] == pytest.approx([number(x) for x in shown], abs=0.011) or new == shown
        assert f"now {d['model']['now'] * 100:.1f}%" in old["title"]
        assert f"long-run {d['model']['long_run'] * 100:.1f}%" in old["title"]


@pinned
def test_stress_matches_with_the_old_rebasing(legacy):
    for s in quant.stress(W):
        old = GOLD["sc_" + s["key"]]
        assert [f"{s['total'] * 100:+.2f}%", f"{s['drawdown'] * 100:.2f}%", f"{s['bench_total'] * 100:+.2f}%"] == old["texts"][1:6:2]


def test_invariants():
    d = quant.analyse(W, 100_000)
    for w in d["windows"].values():                       # chart and headline agree
        assert w["portfolio"][0] == 100 and w["portfolio"][-1] == pytest.approx(100 * (1 + w["total"]), abs=1e-3)
    o = quant.optimise(W, min_w=0.02, max_w=0.2, exclude=["AAPL"], seed=1)
    i = o["tickers"].index("AAPL")
    for p in [o["optimal"], *o["frontier"]]:
        assert sum(p["weights"]) == pytest.approx(1, abs=1e-4) and p["weights"][i] == pytest.approx(0, abs=1e-6)
        assert max(p["weights"]) <= 0.2001
    vols = [p["vol"] for p in o["frontier"]]
    assert vols == sorted(vols)
    f = quant.forecast(W, horizon=63, n_paths=10_000, seed=3)
    assert all(a <= b for lo, hi in zip(f["quantiles"], f["quantiles"][1:]) for a, b in zip(lo, hi))


def test_a_holding_that_stops_trading_is_reported(monkeypatch):
    assert quant.analyse(W, 100_000)["stopped_by"] is None
    cut = {**md.CACHE.closes, "JPM": md.CACHE.closes["JPM"].iloc[:-40]}
    monkeypatch.setattr(md.CACHE, "closes", cut)
    assert quant.analyse(W, 100_000)["stopped_by"]["ticker"] == "JPM"


def test_refresh_never_loses_known_data():
    """Yahoo answering for only some tickers must not drop the rest or blank their sectors."""
    md._merge({"AAPL": md.CACHE.closes["AAPL"]}, {"AAPL": {"sector": "Unknown"}})
    assert len(md.CACHE.closes) > 200
    assert md.get_meta("AAPL")["sector"] == "Technology"


def test_bad_input_is_explained():
    with pytest.raises(ValueError, match="cannot reach 100%"):
        quant.optimise(W, max_w=0.05)
    with pytest.raises(ValueError, match="at least two"):
        quant.optimise({"AAPL": 100})
