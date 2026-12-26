// The four analysis views. Each has mount(root), update() and unmount().
import { $, day, h, num, pct, setFill, signed, tone, usd } from "./format.js";
import { C, drawdowns, FanChart, FrontierChart, LineChart, treemap } from "./charts.js";
import { app, body, cross, post, replace } from "./main.js";

const MINE = "var(--mine)", PICK = "var(--pick)", BENCH = "var(--bench)";
const tall = (rest, lo, hi) => (w) => (w < 560 ? 340 : Math.max(lo, Math.min(hi, innerHeight - rest)));
const bench = () => app.setup.benchmark.replaceAll(" ", "\u00a0");   // keeps the name on one line
const points = (v) => num(Math.abs(v) * 100, 1) + " points";
const key = (cls, color, text) => h("span", {}, h("i", { class: cls, style: { "--c": color } }), text);

function segment(options, get, set, label) {
  const el = h("div", { class: "seg", role: "group", "aria-label": label });
  const draw = () => [...el.children].forEach((b) => b.setAttribute("aria-pressed", b.dataset.v === String(get())));
  el.append(...options.map(([v, text]) => h("button", { type: "button", "data-v": String(v), onclick: () => { set(v); draw(); } }, text)));
  draw(); el.draw = draw;
  return el;
}
const field = (label, control) => h("label", { class: "field" }, h("span", {}, label), control);
const group = (label, control) => h("div", { class: "field" }, h("span", {}, label), control);

/** Run a request for a view: dim while waiting, drop stale answers, show errors in place. */
function loader(stage, errorBox, draw) {
  let turn = 0;
  return async (request) => {
    const mine = ++turn;
    stage.classList.add("busy");
    try {
      const data = await request();
      if (mine !== turn) return;
      errorBox.hidden = true; draw(data);
    } catch (err) {
      if (mine !== turn) return;
      errorBox.textContent = err.message; errorBox.hidden = false;
    } finally { if (mine === turn) stage.classList.remove("busy"); }
  };
}

const METRICS = [
  ["ann_return", "Annualised return", (v) => signed(v, 2), "Geometric: the steady yearly rate that gives the actual end value."],
  ["bench_ann_ret", "Benchmark return", (v) => signed(v, 2), "The S&P 500 with dividends reinvested, over the same days."],
  ["ann_vol", "Volatility", (v) => pct(v, 2), "Standard deviation of daily returns, scaled to a year."],
  ["max_drawdown", "Maximum drawdown", (v) => pct(v, 2), "The worst fall from a peak to the following low."],
  ["sharpe", "Sharpe ratio", num, "Return above Treasury bills, per unit of volatility."],
  ["sortino", "Sortino ratio", num, "Like Sharpe, but only counts volatility on losing days."],
  ["calmar", "Calmar ratio", num, "Annualised return divided by the maximum drawdown."],
  ["omega", "Omega ratio", num, "Gains divided by losses, measured around the risk-free rate."],
  ["var95", "Value at risk, 95%", (v) => pct(v, 2), "One trading day in twenty lost more than this."],
  ["cvar95", "Expected shortfall, 95%", (v) => pct(v, 2), "The average loss on those worst days (CVaR)."],
  ["beta", "Beta, Blume-adjusted", num, "Sensitivity to the benchmark, shrunk a third of the way toward 1."],
  ["beta_raw", "Beta, raw sample", num, "The unadjusted daily estimate, for comparison."],
  ["correlation", "Correlation", num, "How closely daily moves track the benchmark."],
  ["info_ratio", "Information ratio", num, "Return above the benchmark, per unit of tracking error."],
];

// ── Performance ───────────────────────────────────────────────────────────────
const performance = {
  mount(root) {
    this.title = h("h1", {}, "Loading prices"); this.error = h("div", { class: "error", role: "alert", hidden: true }); this.notice = h("div", { class: "note", hidden: true });
    const plot = h("div", { class: "plot" });
    this.stage = h("section", { class: "stage" },
      h("div", { class: "stage-head" }, h("div", {}, this.title), segment([["6M", "6 months"], ["1Y", "1 year"], ["3Y", "3 years"]], () => app.window, (v) => { app.window = v; this.draw(this.data); }, "Backtest window")),
      this.error, this.notice, plot,
      h("div", { class: "key" }, key("", MINE, "Portfolio"), key("dash", BENCH, bench()), h("span", { class: "hint" }, "Drag across the chart to measure any period")));
    this.detail = h("div", { class: "detail", hidden: true });
    root.append(this.stage, this.detail);
    this.chart = new LineChart(plot, { height: tall(330, 400, 600), drawdown: true, bench: bench() });
    this.run = loader(this.stage, this.error, (d) => this.draw(d));
    this.sort = ["weight", -1];
  },
  unmount() { this.chart.destroy(); this.data = null; },
  update() { return this.run(() => post("analyse", body())); },
  draw(d) {
    if (!d) return;
    this.data = d;
    const w = d.windows[app.window], span = { "6M": "six months", "1Y": "one year", "3Y": "three years" }[app.window];
    this.title.replaceChildren(h("span", { class: "big" }, usd(app.total * (1 + w.total))), `${usd(app.total)} invested ${span} ago, `, h("span", { class: tone(w.total) }, signed(w.total)),
      w.bench_total == null ? "." : h("span", {}, `. The ${bench()} returned `, h("span", { class: tone(w.bench_total) }, signed(w.bench_total)), "."));
    if (d.limited_by && app.window === "3Y") {
      this.title.replaceChildren(this.title.firstChild, `${usd(app.total)} invested on ${day(w.dates[0])}, `, h("span", { class: tone(w.total) }, signed(w.total)), `. The ${bench()} returned ${signed(w.bench_total)}.`);
    }
    const notes = [];
    if (d.limited_by) notes.push(`${d.limited_by.ticker} has only traded since ${day(d.limited_by.from)}, so every figure for this portfolio starts there.`);
    if (d.stopped_by) notes.push(`${d.stopped_by.ticker} has no prices after ${day(d.stopped_by.to)}, so every figure for this portfolio stops there.`);
    if (d.missing.length) notes.push(`No prices for ${d.missing.join(", ")}: left out of the backtest.`);
    this.notice.textContent = notes.join(" "); this.notice.hidden = !notes.length;
    this.chart.set({ dates: w.dates, portfolio: w.portfolio, benchmark: w.benchmark });
    this.drawDetail(d, w);
  },
  drawDetail(d, w) {
    const m = d.metrics, col = { "6M": "m6", "1Y": "y1", "3Y": "y3" }[app.window], label = { "6M": "6-month return", "1Y": "1-year return", "3Y": "3-year return" }[app.window];
    const map = h("div", { class: "treemap" }), scale = h("span", { class: "scale" }), countries = {};
    for (const p of d.positions) countries[p.country] = (countries[p.country] || 0) + p.weight;
    const where = Object.entries(countries).sort((a, b) => b[1] - a[1]).map(([c, v]) => `${c} ${pct(v, 0)}`).join(", ");
    this.table = h("div", { class: "scroll", tabindex: "0", role: "region", "aria-label": "Holdings table" });
    this.detail.hidden = false;
    this.detail.replaceChildren(
      h("section", {}, h("h2", {}, "Where the money sits"), h("p", {}, `Area is weight, grouped by sector. Colour shows whether each holding beat the ${bench()} over the window, and the figure is its own return. By country: ${where}.`), map, h("div", { class: "row", style: { "margin-top": "10px" } }, scale)),
      h("section", {}, h("h2", {}, "Risk profile"), h("p", {}, `Always measured on the full history${d.limited_by ? "" : " of 36 months"}, because tail estimates from a shorter window are mostly noise. Last session: ${signed(d.day, 2)}. Volatility over the selected window: ${pct(w.vol, 2)}.`),
        h("dl", { class: "metrics grid" }, METRICS.filter(([k]) => m[k] != null).map(([k, name, f, why]) => h("div", {}, h("dt", {}, name), h("dd", {}, f(m[k])), h("p", {}, why))))),
      h("section", {}, h("h2", {}, "Holdings"), h("p", {}, "Trailing total returns, dividends included. Volatility and beta use the full history."), this.table));
    const cap = { "6M": 0.3, "1Y": 0.5, "3Y": 1 }[app.window];
    treemap(map, d.positions, col, label, cap); scale.append(`${cap * 100} points behind the index`, h("i"), `${cap * 100} ahead`);
    this.drawTable();
  },
  drawTable() {
    const cols = [["ticker", "Holding"], ["weight", "Weight", (v) => pct(v, 2)], ["value", "Value", usd], ["price", "Price", (v) => "$" + v.toFixed(2)], ["day", "Day", signed, 2], ["m1", "1 month", signed], ["m6", "6 months", signed], ["y1", "1 year", signed], ["y3", "3 years", signed], ["vol", "Volatility", pct], ["beta", "Beta", num]];
    const [by, dir] = this.sort, colored = new Set(["day", "m1", "m6", "y1", "y3"]);
    const rows = [...this.data.positions].sort((a, b) => (by === "ticker" ? a.ticker.localeCompare(b.ticker) * -dir : ((a[by] ?? -Infinity) - (b[by] ?? -Infinity)) * dir));
    this.table.replaceChildren(h("table", {}, h("thead", {}, h("tr", {}, cols.map(([k, name]) => h("th", { scope: "col", "aria-sort": k === by ? (dir < 0 ? "descending" : "ascending") : null },
      h("button", { onclick: () => { this.sort = [k, k === by ? -dir : -1]; this.drawTable(); this.table.querySelector("[aria-sort] button").focus(); } }, name))))),
      h("tbody", {}, rows.map((p) => h("tr", {}, cols.map(([k, , f, dp]) => k === "ticker" ? h("td", { class: "who" }, h("b", {}, p.ticker), h("span", {}, p.name)) : h("td", { class: colored.has(k) ? tone(p[k]) : "" }, p[k] == null ? "n/a" : f(p[k], dp))))))));
  },
};

// ── Optimise ──────────────────────────────────────────────────────────────────
const optimise = {
  mount(root) {
    const o = app.optimiser, again = () => this.update();
    const limit = (k, lo, hi) => h("input", { type: "number", min: String(lo), max: String(hi), step: "0.5", value: String(o[k]), onchange: (e) => { const v = parseFloat(e.target.value); o[k] = isFinite(v) ? Math.max(lo, Math.min(hi, v)) : o[k]; e.target.value = o[k]; again(); } });
    this.title = h("h1", {}, "Solving the frontier"); this.sub = h("p", { class: "sub" }); this.error = h("div", { class: "error", role: "alert", hidden: true }); this.notice = h("div", { class: "note", hidden: true });
    const plot = h("div", { class: "plot" });
    this.list = h("ul", { class: "mix" });
    this.back = h("button", { class: "btn", onclick: () => this.select(this.data.optimal) }, "Back to optimum");
    this.stage = h("section", { class: "stage" }, h("div", { class: "stage-head" }, h("div", {}, this.title, this.sub)),
      h("div", { class: "controls" }, group("Find the mix with", segment([["sharpe", "Highest Sharpe"], ["min_vol", "Lowest volatility"], ["sortino", "Highest Sortino"]], () => o.objective, (v) => { o.objective = v; again(); }, "Objective")),
        field("Min weight %", limit("min", 0, 20)), field("Max weight %", limit("max", 5, 100))),
      this.error, this.notice,
      h("div", { class: "split" }, h("div", {}, plot, h("div", { class: "key" }, key("dot", MINE, "Yours"), key("dot", PICK, "Selected"), key("", "var(--on-stage)", "Frontier"), key("box", "#8FC9C4", "Random mixes (palest: best Sharpe)"), h("span", { class: "hint" }, "Drag along the frontier"))),
        h("div", { class: "side" }, h("h2", {}, "Weights"), this.list, h("div", { class: "actions" }, h("button", { class: "btn pick", onclick: () => this.use() }, "Use these weights"), this.back))));
    this.detail = h("div", { class: "detail", hidden: true });
    root.append(this.stage, this.detail);
    this.chart = new FrontierChart(plot, { height: tall(390, 400, 580), onpick: (p) => this.select(p, false) });
    this.run = loader(this.stage, this.error, (d) => this.draw(d));
  },
  unmount() { this.chart.destroy(); },
  update() {
    const o = app.optimiser;
    return this.run(() => post("optimise", body({ total_value: 100000, objective: o.objective, min_weight: o.min, max_weight: o.max, exclude: [...o.exclude] })));
  },
  draw(d) {
    this.data = d;
    const notes = [];
    if (!d.solved) notes.push("The optimiser did not converge with these limits, so this shows an equal-weight mix.");
    if (d.floor_relaxed) notes.push(`That minimum cannot fit ${d.tickers.length} holdings, so it was lowered to ${num(50 / (d.tickers.length - app.optimiser.exclude.size), 1)}%.`);
    this.notice.textContent = notes.join(" "); this.notice.hidden = !notes.length;
    this.list.replaceChildren(...d.tickers.map((t) => {
      const off = app.optimiser.exclude.has(t);
      return h("li", { class: off ? "off" : "" }, h("b", {}, t), h("span", { class: "track" }, h("i", { class: "new" }), h("i", { class: "now" })), h("span", { class: "num" }),
        h("button", { "aria-pressed": String(off), "aria-label": off ? `Include ${t} again` : `Exclude ${t}`, title: off ? "Include again" : "Exclude", onclick: () => { off ? app.optimiser.exclude.delete(t) : app.optimiser.exclude.add(t); this.update(); } }, cross()));
    }));
    this.detail.hidden = false;
    this.compare = h("div", { class: "scroll" }); this.targets = h("div", {});
    this.detail.replaceChildren(h("div", { class: "two" },
      h("section", {}, h("h2", {}, "What would have changed"), h("p", {}, "Both mixes replayed over the same history. The optimiser has already seen these prices, so its advantage here is partly hindsight."), this.compare),
      h("section", {}, this.targets)));
    this.select(d.optimal);
  },
  select(p, redraw = true) {
    const d = this.data, o = app.optimiser; this.picked = p;
    if (redraw) this.chart.set(d, p);
    const best = p === d.optimal, a = d.current, goal = { sharpe: "best risk-adjusted", min_vol: "calmest", sortino: "best downside-adjusted" }[o.objective];
    const dv = p.vol - a.vol, dr = p.ret - a.ret, word = (v, up, down) => `${points(v)} ${v >= 0 ? up : down}`;
    this.title.textContent = best ? `The ${goal} mix sits at ${pct(p.vol)} volatility. Yours is at ${pct(a.vol)}.` : `This mix: ${pct(p.vol)} volatility for ${pct(p.ret)} expected return.`;
    this.sub.textContent = `Against your weights, expected return is ${word(dr, "higher", "lower")} a year and volatility ${word(dv, "higher", "lower")}. Expected returns come from past averages, pulled halfway to the group mean.`;
    this.back.disabled = best;
    const top = Math.max(...a.weights, ...d.optimal.weights, ...d.frontier.flatMap((f) => f.weights));
    [...this.list.children].forEach((li, i) => {
      $(".new", li).style.setProperty("--w", p.weights[i] / top); $(".now", li).style.setProperty("--w", a.weights[i] / top);
      $(".num", li).replaceChildren(h("span", {}, pct(a.weights[i]) + " to "), pct(p.weights[i]));
    });
    app.mix = { weights: Object.fromEntries(d.tickers.map((t, i) => [t, p.weights[i] * 100]).filter(([, w]) => w > 0.005)), label: best ? "Optimised" : "Selected mix" };
    const shown = METRICS.filter(([k]) => k !== "beta_raw" && k !== "bench_ann_ret" && a.metrics[k] != null);
    this.compare.replaceChildren(h("table", {}, h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Full history"), h("th", { scope: "col" }, h("i", { class: "swatch", style: { "--c": "var(--mine)" } }), "Yours"), h("th", { scope: "col" }, h("i", { class: "swatch", style: { "--c": "var(--pick-ink)" } }), best ? "Optimum" : "Selected"))),
      h("tbody", {}, shown.map(([k, name, f]) => h("tr", {}, h("th", { scope: "row" }, name), h("td", {}, f(a.metrics[k])), h("td", {}, f(p.metrics[k])))))));
    this.drawTargets();
  },
  drawTargets() {
    const o = app.optimiser, modes = app.setup.risk_modes, t = modes[o.mode], d = this.data, a = d.current.metrics, b = this.picked.metrics;
    const rows = [["Volatility", "max", t.vol, "ann_vol", pct, 1], ["Maximum drawdown", "max", t.max_dd, "max_drawdown", pct, -1], ["Value at risk, 95%", "max", t.var95, "var95", pct, 1], ["Beta", "max", t.beta, "beta", num, 1], ["Sharpe ratio", "min", t.sharpe, "sharpe", num, 1], ["Calmar ratio", "min", t.calmar, "calmar", num, 1]];
    const cell = (m, [, rule, goal, k, f, sign]) => { const v = m[k] * sign, ok = rule === "max" ? v <= goal : v >= goal; return h("td", {}, f(v), " ", h("span", { class: ok ? "met" : "miss" }, ok ? "met" : "missed")); };
    const reach = d.frontier.filter((p) => p.vol <= t.vol).at(-1);
    const select = h("select", { "aria-label": "Risk appetite", onchange: (e) => { o.mode = e.target.value; this.drawTargets(); } }, Object.keys(modes).map((m) => h("option", { value: m, selected: m === o.mode }, m)));
    this.targets.replaceChildren(h("div", { class: "row" }, h("h2", {}, "Does it fit your risk appetite?"), select),
      h("p", { class: "lede" }, "Targets are a checklist on past figures. They do not steer the optimiser unless you move to the volatility limit below."),
      h("div", { class: "scroll" }, h("table", {}, h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Target"), h("th", { scope: "col" }, "Limit"), h("th", { scope: "col" }, "Yours"), h("th", { scope: "col" }, this.picked === d.optimal ? "Optimum" : "Selected"))),
        h("tbody", {}, rows.map((r) => h("tr", {}, h("th", { scope: "row" }, r[0]), h("td", {}, `${r[1]} ${r[4](r[2])}`), cell(a, r), cell(b, r)))))),
      h("div", { class: "row", style: { "margin-top": "14px" } }, reach ? h("button", { class: "btn primary", onclick: () => { this.select(reach); scrollTo({ top: 0, behavior: "smooth" }); } }, `Select the best mix under ${pct(t.vol, 0)} volatility`)
        : h("span", { class: "muted" }, d.frontier.length ? `No mix of these holdings gets below ${pct(d.frontier[0].vol)} volatility, so the ${pct(t.vol, 0)} limit is out of reach.` : "")));
  },
  use() { if (app.mix) replace(Object.entries(app.mix.weights).map(([t, w]) => ({ t, w: +w.toFixed(2) })), "Your portfolio now uses these weights."); },
};

// ── Forecast ──────────────────────────────────────────────────────────────────
const span = (days) => { const m = Math.round(days / 21); return m % 12 === 0 ? `${m / 12} year${m > 12 ? "s" : ""}` : `${m} month${m > 1 ? "s" : ""}`; };
const forecast = {
  mount(root) {
    const f = app.forecast, soon = () => { clearTimeout(this.t); this.t = setTimeout(() => this.update(), 220); };
    this.title = h("h1", {}, "Simulating"); this.error = h("div", { class: "error", role: "alert", hidden: true });
    const plot = h("div", { class: "plot" }), out = h("span", {});
    const horizon = h("input", { type: "range", min: "21", max: "1260", step: "21", value: String(f.horizon), "aria-label": "Horizon" });
    const show = () => { out.textContent = `Horizon: ${span(f.horizon)} (${f.horizon} sessions)`; horizon.setAttribute("aria-valuetext", span(f.horizon)); setFill(horizon); };
    horizon.addEventListener("input", () => { f.horizon = +horizon.value; show(); soon(); }); show();
    this.source = h("div", {});
    this.target = h("input", { type: "range", min: "0", max: "1000", "aria-label": "Target value" }); this.targetOut = h("span", {});
    this.target.addEventListener("input", () => { const [lo, hi] = this.chart.dom; this.aim(lo + (this.target.value / 1000) * (hi - lo)); });
    this.stage = h("section", { class: "stage" }, h("div", { class: "stage-head" }, h("div", {}, this.title)),
      h("div", { class: "controls" }, this.source, h("label", { class: "field wide" }, out, horizon), group("Outer band", segment([["5_95", "5\u201395%"], ["10_90", "10\u201390%"], ["25_75", "25\u201375%"]], () => f.band, (v) => { f.band = v; this.update(); }, "Outer band")),
        field("Paths", h("select", { onchange: (e) => { f.paths = +e.target.value; this.update(); } }, [10000, 50000, 100000, 200000].map((n) => h("option", { value: String(n), selected: n === f.paths }, n.toLocaleString("en-US"))))),
        h("button", { class: "btn", onclick: () => this.update(true) }, "Draw new paths")),
      this.error, plot,
      h("div", { class: "controls", style: { margin: "12px 0 0" } }, h("label", { class: "field wide" }, this.targetOut, this.target), this.chance = h("strong", {})),
      this.key = h("div", { class: "key" }));
    this.detail = h("div", { class: "detail", hidden: true });
    root.append(this.stage, this.detail);
    this.chart = new FanChart(plot, { height: tall(430, 380, 560), ontarget: (t) => this.aim(t) });
    this.run = loader(this.stage, this.error, (d) => this.draw(d));
  },
  unmount() { clearTimeout(this.t); this.chart.destroy(); this.data = null; },
  update(fresh = false) {
    const f = app.forecast, mix = f.source === "mix" && app.mix;
    this.source.replaceChildren(...(app.mix ? [group("Simulate", segment([["mine", "Your portfolio"], ["mix", app.mix.label]], () => f.source, (v) => { f.source = v; this.update(); }, "Portfolio to simulate"))] : []));
    return this.run(() => post("forecast", body({ ...(mix ? { weights: mix.weights } : {}), horizon: f.horizon, paths: f.paths, band: f.band }), { fresh }));
  },
  aim(t) { this.goal = (t / 100) * app.total; this.chart.setTarget(t); this.drawChance(); },
  drawChance() {
    const t = this.chart.target, [lo, hi] = this.chart.dom, p = this.chart.chance(this.data.steps.length - 1);
    this.target.value = ((t - lo) / (hi - lo)) * 1000; setFill(this.target);
    this.targetOut.textContent = `Target: ${usd((t / 100) * this.data.total_value)}`; this.target.setAttribute("aria-valuetext", usd((t / 100) * this.data.total_value));
    this.chance.textContent = `${p > 0.995 ? "Over 99%" : p < 0.005 ? "Under 1%" : pct(p, 0)} of paths end above it`;
  },
  draw(d) {
    const s = d.stats, m = d.model, mix = app.forecast.source === "mix", color = mix ? C.pick : C.mine, v = d.total_value, [lo, hi] = d.band;
    this.data = d;
    this.goal ??= v * 1.1;
    const keep = (this.goal / v) * 100;
    this.chart.set(d, { color, target: keep }); this.chart.target = Math.max(this.chart.dom[0], Math.min(this.chart.dom[1], keep));
    this.drawChance();
    this.title.replaceChildren(h("span", { class: "big" }, usd(v * (1 + s.median))), `is the middle outcome after ${span(d.horizon)}. ${100 - hi === 5 ? "One path in twenty" : 100 - hi === 10 ? "One path in ten" : "One path in four"} ends below ${usd(v * (1 + s.bear))}.`);
    this.key.replaceChildren(key("", mix ? PICK : MINE, "Median"), key("box", mix ? "#4A7F9F" : "#78713A", "25 to 75%"), ...(lo === 25 ? [] : [key("box", mix ? "#26566B" : "#3E5439", `${lo} to ${hi}%`)]), h("span", { class: "hint" }, "Drag the target line. Hover to see the spread of outcomes on any date"));
    this.detail.hidden = false;
    const stats = [["Expected return", signed(s.expected, 1), "Mean of all paths. Above the median because gains can compound without limit."], ["Median return", signed(s.median, 1), "Half the paths do better, half do worse."], [`Strong outcome, ${hi}th percentile`, signed(s.bull, 1), `Only ${100 - hi} in 100 paths do better.`], [`Weak outcome, ${lo}th percentile`, signed(s.bear, 1), `${lo} in 100 paths do worse.`], ["Chance of any gain", pct(s.prob_gain, 1), "Share of paths that end above the starting amount."], ["Expected value", usd(s.expected_value), "The starting amount grown by the mean return."]];
    const facts = [["Growth assumption", signed(d.drift, 1) + " a year", "The portfolio's own geometric return over the sample, carried forward. This is the most influential input and the least reliable one."]];
    if (m.kind === "garch") facts.push(["Volatility today", pct(m.now), "One-day-ahead GARCH(1,1) forecast, annualised."], ["Long-run volatility", pct(m.long_run), `Where volatility settles. Shocks fade at α + β = ${num(m.alpha + m.beta, 3)} a day.`]);
    else facts.push(["Volatility", pct(m.sigma), "Held constant: the GARCH fit was not stable for this portfolio."]);
    facts.push(["Daily shocks", "Student-t, 5 d.f.", "Fatter tails than a normal distribution, scaled to unit variance."], ["Paths", d.paths.toLocaleString("en-US"), d.capped ? "Fewer than requested, to fit in memory." : "Independent simulated histories."]);
    const list = (rows) => h("dl", { class: "metrics grid", style: { "grid-template-columns": "1fr" } }, rows.map(([a, b, c]) => h("div", {}, h("dt", {}, a), h("dd", {}, b), h("p", {}, c))));
    this.detail.replaceChildren(h("div", { class: "two" }, h("section", {}, h("h2", {}, `Outcomes after ${span(d.horizon)}`), h("p", {}, "A distribution, not a prediction."), list(stats)),
      h("section", {}, h("h2", {}, "What drives it"), h("p", {}, "If the last three years were unusually good, so is every line on this chart."), list(facts))));
  },
};

// ── Stress test ───────────────────────────────────────────────────────────────
const stress = {
  mount(root) {
    this.pick ??= "covid";
    this.title = h("h1", {}, "Replaying past crises"); this.sub = h("p", { class: "sub" }); this.error = h("div", { class: "error", role: "alert", hidden: true });
    this.list = h("div", { class: "crises" }); const plot = h("div", { class: "plot" });
    this.stage = h("section", { class: "stage" }, h("div", { class: "stage-head" }, h("div", {}, this.title, this.sub), h("button", { class: "btn", onclick: () => this.chart.replay() }, "Replay day by day")), this.error,
      h("div", { class: "split", style: { "margin-top": "14px" } }, h("div", {}, plot, h("div", { class: "key" }, key("", MINE, "Portfolio"), key("dash", BENCH, bench()), h("span", { class: "hint" }, "Drag across the chart to measure any period"))),
        h("div", { class: "side" }, h("h2", {}, "Seven selloffs"), this.list)));
    this.detail = h("div", { class: "detail", hidden: true });
    root.append(this.stage, this.detail);
    this.chart = new LineChart(plot, { height: tall(300, 400, 560), bench: bench() });
    this.run = loader(this.stage, this.error, (d) => { this.data = d; this.draw(); });
  },
  unmount() { this.chart.destroy(); },
  update() { return this.run(() => post("stress", body({ total_value: 100000 }))); },
  draw() {
    const d = this.data, usable = d.filter((s) => s.available), s = d.find((x) => x.key === this.pick && x.available) || usable[0];
    if (!s) { this.error.textContent = "None of these holdings traded during any of the replayed crises."; this.error.hidden = false; this.list.replaceChildren(); this.detail.hidden = true; return; }
    const worst = Math.max(...usable.flatMap((x) => [Math.abs(x.total), Math.abs(x.bench_total ?? 0)]));
    const year = (x) => x.year;
    this.list.replaceChildren(...d.map((x) => h("button", { type: "button", disabled: !x.available, "aria-pressed": String(x === s), onclick: () => { this.pick = x.key; this.draw(); this.list.querySelector("[aria-pressed=true]").focus({ preventScroll: true }); } },
      h("span", {}, x.title, " ", h("span", { class: "when" }, year(x))), h("span", { class: "num " + tone(x.total) }, x.available ? signed(x.total) : "no data"),
      x.available ? h("span", { class: "bars" }, h("i", { style: { "--c": MINE, "--w": Math.abs(x.total) / worst } }), h("i", { style: { "--c": BENCH, "--w": Math.abs(x.bench_total ?? 0) / worst } })) : null)));
    const diff = s.total - (s.bench_total ?? 0);
    this.title.replaceChildren(`${s.title}: `, h("span", { class: tone(s.total) }, signed(s.total)), s.bench_total == null ? "" : h("span", {}, `, against ${signed(s.bench_total)} for the ${bench()}.`));
    this.sub.textContent = `${day(s.dates[0])} to ${day(s.dates.at(-1))}. Deepest fall ${pct(s.drawdown)}. ${s.bench_total == null ? "" : Math.abs(diff) < 0.0005 ? "In line with the index." : `${points(diff)} ${diff > 0 ? "better" : "worse"} than the index.`}`;
    this.chart.set({ dates: s.dates, portfolio: s.portfolio, benchmark: s.benchmark });
    this.detail.hidden = false;
    const m = Math.max(...s.tickers.map((t) => Math.abs(t.ret))), neg = Math.max(0, ...s.tickers.map((t) => -t.ret)), pos = Math.max(0, ...s.tickers.map((t) => t.ret)), total = (neg + pos) || 1;
    const zero = 12 + (neg / total) * 76, unit = 76 / total;
    this.detail.replaceChildren(
      ...(s.excluded.length ? [h("div", { class: "note" }, `${s.excluded.join(", ")} had no prices in this period. The other weights were scaled up to fill the gap.`)] : []),
      h("section", {}, h("h2", {}, "Who fell furthest"), h("p", {}, "Return of each holding over the window."),
        h("ul", { class: "movers grid" }, s.tickers.map((t) => h("li", {}, h("b", {}, t.ticker), h("span", { class: "nm" }, t.name), h("span", { class: "bar" },
          h("i", { style: { left: (t.ret < 0 ? zero + t.ret * unit : zero) + "%", width: Math.max(0.3, Math.abs(t.ret) * unit) + "%", background: t.ret < 0 ? "var(--down)" : "var(--up)" } }),
          h("span", { style: t.ret < 0 ? { right: 100 - (zero + t.ret * unit) + 0.8 + "%" } : { left: zero + t.ret * unit + 0.8 + "%" } }, signed(t.ret))))))),
      h("section", {}, h("h2", {}, "Read this with care"), h("p", {}, "The replay uses companies that are large today. Firms that failed or shrank in these crises are missing, so the results look more resilient than a portfolio chosen at the time would have been (survivorship bias). Weights are held constant by rebalancing every day, without trading costs.")));
  },
};

export const views = { performance, optimise, forecast, stress };
