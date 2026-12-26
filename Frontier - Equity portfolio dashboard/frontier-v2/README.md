# Frontier

Portfolio analytics for S&P 500 large caps. Build a portfolio, see how it would have
performed, optimise it, simulate its future and replay it through past crises.

**Live demo:** https://huggingface.co/spaces/dpetro05/Frontier

![Frontier, the efficient frontier view](docs/performance.png)  ![Frontier, the efficient frontier view](docs/optimise.png)  

## What it does

| View | Question it answers | What you can do |
|---|---|---|
| Performance | How would it have done, and how risky was it? | Drag across the chart to measure any period; sort the holdings; compare each one with the index |
| Optimise | Is there a better mix of the same holdings? | Drag along the efficient frontier and watch the weights change; check the result against a risk appetite |
| Forecast | What range of outcomes is plausible? | Drag a target line to read the chance of beating it; hover any date to see the spread |
| Stress test | How would it have handled past crises? | Compare seven selloffs; replay one day by day |

Weights are edited in a panel that stays beside every view, so each change shows its effect
straight away. A portfolio is saved in the visitor's browser and can be shared as a link.

## Methods

- **Returns.** Dividend-adjusted closes against the S&P 500 *Total Return* index.
  Annualised returns are geometric throughout. Weights are held constant, which means
  daily rebalancing without trading costs.
- **Risk.** Volatility, Sharpe, Sortino, Calmar, Omega, historical VaR and expected
  shortfall at 95%, correlation, information ratio, and beta with the Blume adjustment
  (0.67 x sample + 0.33). Always estimated on 36 months, whatever window is displayed.
- **Optimiser.** Long-only mean-variance solved with SLSQP, using a Ledoit-Wolf covariance
  matrix and means shrunk halfway to the cross-sectional average. The frontier is 60 solved
  portfolios from minimum variance to maximum return.
- **Forecast.** Monte Carlo over simulated GARCH(1,1) variance paths with standardised
  Student-t(5) shocks. Drift is the portfolio's realised geometric return.
- **Stress tests.** Current weights replayed through seven windows from 2008 to 2022.

## Known limits

- Past means are weak forecasts, even shrunk. Institutional practice would start from
  equilibrium-implied returns.
- The optimised mix is compared on the same history it was fitted to, so its advantage is
  partly hindsight.
- The forecast drift extrapolates the last three years. After a strong run, it is optimistic.
- Stress replays use today's large caps and therefore carry survivorship bias.
- Correlations are treated as fixed. In real crises they rise.

Nothing here is investment advice.

## Run it

Python 3.11 or newer.

```
python -m venv .venv
.venv\Scripts\Activate.ps1          # Windows PowerShell
source .venv/bin/activate           # macOS or Linux
pip install -r requirements.txt
python app.py
```

The browser opens at http://127.0.0.1:8050. Prices download from Yahoo as they are needed,
and the snapshot in `data/` is used if Yahoo does not answer. API documentation is at
`/docs`.

## Code

```
app.py              FastAPI routes and input checks
quant.py            the models: pure functions, no web code
market_data.py      ticker list, Yahoo downloads, cache and refresh schedule
build_snapshot.py   rebuilds data/
static/             the page: index.html, styles.css and four JavaScript modules
tests/              model tests against recorded numbers, and browser tests
```

The front end is plain JavaScript with hand-written canvas charts. There is no build step
and no third-party script.

## Tests

```
pip install -r requirements-dev.txt
playwright install chromium
pytest
```

`tests/test_quant.py` compares every figure with those recorded from the earlier Dash
version of the app. `tests/test_ui.py` drives the page in Chromium at six screen sizes.

See [DEPLOY.md](DEPLOY.md) for Hugging Face Spaces.

Typeface: Archivo, SIL Open Font License (`static/fonts/ARCHIVO-LICENSE.txt`).
