// The nine-step guide. Written here as trusted markup; no outside text is inserted.
import { $ } from "./format.js";

const STEPS = [
  ["Welcome to Frontier", `<p>Frontier takes a portfolio of S&amp;P 500 large caps from construction to risk analysis, optimisation and simulation. Your portfolio stays in the panel on the left, and every view answers a different question about it:</p>
    <ul><li><b>Performance:</b> how would it have done, and how risky was it?</li><li><b>Optimise:</b> is there a better mix of the same holdings?</li><li><b>Forecast:</b> what range of outcomes is plausible from here?</li><li><b>Stress test:</b> how would it have handled past crises?</li></ul>
    <p>This guide explains the models behind the numbers. Close it at any time and reopen it from the Guide button.</p>`],
  ["Defining the portfolio", `<p>A portfolio is a set of companies with percentage weights, plus an amount invested. Search to add a holding, then drag its slider or type a weight. Every view updates as you go.</p>
    <p>Weights should add up to 100%. If they do not, the analysis uses their proportions, and <b>Rescale to 100%</b> makes the figures in the panel match.</p>
    <p>Your portfolio is saved in this browser only. <b>Copy link</b> creates an address that opens the same portfolio for someone else.</p>`],
  ["The data behind everything", `<p>The analytics use 36 months of daily closing prices, adjusted for dividends and splits. Shorter windows turn tail measures such as VaR into noise. Much longer ones average over conditions that no longer describe the market.</p>
    <p>The benchmark is the <b>S&amp;P 500 Total Return index</b>, not the familiar price index. The holdings include reinvested dividends, so the benchmark must too. Otherwise any portfolio would look better by roughly the dividend yield every year.</p><p>The risk-free rate is the 13-week US Treasury bill yield.</p>`],
  ["Performance: the backtest", `<p>The chart starts both the portfolio and the benchmark at 100, so the gap between them is the cumulative difference. The strip below shows how far the portfolio was under its previous peak. Drag across the chart to measure any period.</p>
    <p>Reported yearly returns are geometric: the constant rate that gives the actual end value. Annualising the average daily return would overstate growth for volatile assets. Forecasts use the same convention.</p><p>The backtest holds the weights constant, which means rebalancing every day at no cost. Real results would be a little lower.</p>`],
  ["Performance: reading the risk profile", `<p><b>Sharpe</b> is excess return per unit of total volatility. <b>Sortino</b> counts only the volatility of losing days. <b>Calmar</b> divides return by the worst peak-to-trough fall.</p>
    <p><b>VaR 95%</b> is the daily loss exceeded on the worst 5% of days. <b>Expected shortfall</b> (CVaR) is the average loss on those days, which answers the better question: when things go wrong, how wrong on average? It is also the theoretically sounder of the two.</p>
    <p><b>Beta</b> measures co-movement with the benchmark. Daily estimates are noisy, so the headline value is Blume-adjusted: shrunk a third of the way toward 1, because betas tend to drift toward the market average.</p>`],
  ["Performance: where the money sits", `<p>The map groups holdings by sector. Area is weight, and colour is the return over the window you selected. Concentration that looks harmless in a list is usually obvious here.</p><p>The table below it shows trailing returns for each holding, with its own volatility and Blume-adjusted beta. Select a column heading to sort.</p>`],
  ["Optimise: mean-variance and its repairs", `<p>The optimiser solves the Markowitz problem: among long-only, fully invested mixes of your holdings, find the one with the highest Sharpe, lowest volatility or highest Sortino, within your weight limits.</p>
    <p>Naive mean-variance loads up on whatever was lucky in the sample. Two standard repairs reduce that. <b>Ledoit-Wolf shrinkage</b> steadies the covariance matrix, and <b>James-Stein style shrinkage</b> pulls each historical mean toward the group average.</p>
    <p>The cloud is 10,000 random mixes. The line is the efficient frontier, and you can drag the blue point along it. Its return axis is arithmetic, because that is the space mean-variance mathematics is defined in. Even shrunk historical means are weak forecasts. Institutional practice uses equilibrium-implied returns, which are beyond this build.</p>`],
  ["Forecast: the Monte Carlo engine", `<p>The simulation draws thousands of possible futures. Each day adds a fixed growth rate and a random shock scaled by that day's volatility.</p>
    <p>Volatility comes from a fitted <b>GARCH(1,1)</b> model, so calm and turbulent stretches cluster as they do in real markets, then drift back to a long-run level. Shocks are Student-t with 5 degrees of freedom, which gives fat tails without inflating volatility.</p>
    <p>Growth is anchored to the portfolio's realised geometric return, so the median path compounds at the rate in the Performance view. After a strong three years, that makes the whole fan optimistic. If the GARCH fit is unstable, the engine falls back to constant volatility and says so.</p>`],
  ["Stress tests and limitations", `<p>The replay applies your current weights to seven selloffs, from the 2008 financial crisis to the 2022 rate-hike bear market.</p><p><b>Survivorship bias:</b> it uses companies that are large today, the ones that survived, so results look more resilient than they would have been.</p>
    <p><b>Fixed correlations:</b> the optimiser estimates correlations over the whole window. In real crises they rise, and diversification weakens exactly when it is needed.</p><p>Everything here is a historical estimate, and forecasts are illustrative. Nothing in Frontier is investment advice.</p>`],
];

export function initGuide() {
  const box = $("#guide"), next = $("#guide-next"), back = $("#guide-back"); let i = 0;
  const draw = () => {
    $("#guide-title").textContent = STEPS[i][0]; $("#guide-body").innerHTML = STEPS[i][1]; $("#guide-body").scrollTop = 0;
    $("#guide-progress").textContent = `Step ${i + 1} of ${STEPS.length}`; back.disabled = i === 0; next.textContent = i === STEPS.length - 1 ? "Finish" : "Next";
  };
  $("#open-guide").addEventListener("click", () => { i = 0; draw(); box.showModal(); next.focus(); });
  $("#guide-close").addEventListener("click", () => box.close());
  box.addEventListener("click", (e) => { if (e.target === box) box.close(); });
  next.addEventListener("click", () => { if (i === STEPS.length - 1) return box.close(); i++; draw(); });
  back.addEventListener("click", () => { i--; draw(); });
}
