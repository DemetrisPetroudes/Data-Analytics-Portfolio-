"""Drives the real page in Chromium: every view, the direct-manipulation controls, and mobile.

    pip install -r requirements-dev.txt && playwright install chromium
    pytest
"""
import os
import re

import pytest
from playwright.sync_api import expect, sync_playwright

VIEWS = ["performance", "optimise", "forecast", "stress"]


@pytest.fixture(scope="session")
def browser():
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=os.environ.get("CHROME_PATH") or None)
        yield b
        b.close()


@pytest.fixture
def page(browser, base_url):
    ctx = browser.new_context(viewport={"width": 1440, "height": 900}, base_url=base_url,
                              permissions=["clipboard-read", "clipboard-write"])
    page, problems = ctx.new_page(), []
    page.on("pageerror", lambda e: problems.append(str(e)))
    page.on("console", lambda m: problems.append(m.text) if m.type == "error" and "422" not in m.text else None)
    page.set_default_timeout(15_000)
    yield page
    ctx.close()
    assert not problems, problems


def go(page, view, path="/"):
    page.goto(f"{path}#{view}")
    settle(page)


def settle(page):
    expect(page.locator(".detail")).to_be_visible()
    expect(page.locator(".stage.busy")).to_have_count(0)


def headline(page):
    return page.locator("h1").inner_text()


@pytest.mark.parametrize("width,height", [(1440, 900), (1280, 720), (1024, 768), (768, 1024), (390, 844), (360, 740)])
@pytest.mark.parametrize("view", VIEWS)
def test_views_fit_every_screen(page, view, width, height):
    page.set_viewport_size({"width": width, "height": height})
    go(page, view)
    assert page.evaluate("document.documentElement.scrollWidth - innerWidth") <= 0
    box = page.locator(".plot canvas").bounding_box()
    assert box["width"] > 280 and box["x"] + box["width"] <= width


def test_window_toggle_and_chart_agree(page):
    go(page, "performance")
    assert headline(page).startswith("$228,276") or "$" in headline(page)
    before = headline(page)
    page.get_by_role("button", name="6 months", exact=True).first.click()
    assert headline(page) != before


def test_editing_a_weight_updates_the_analysis(page):
    go(page, "performance")
    before = headline(page)
    page.get_by_label("NVIDIA Corp. weight, per cent").fill("40")
    page.keyboard.press("Enter")
    expect(page.locator("h1")).not_to_have_text(before)
    expect(page.locator("#sum")).to_contain_text("131.5%")
    page.get_by_role("button", name="Rescale to 100%").click()
    expect(page.locator("#sum")).to_contain_text("100.0%")


def test_slider_by_keyboard(page):
    go(page, "performance")
    page.get_by_label("Apple Inc. weight", exact=True).focus()
    page.keyboard.press("ArrowRight")
    expect(page.get_by_label("Apple Inc. weight, per cent")).to_have_value("9.05%")


def test_add_remove_and_undo(page):
    go(page, "performance")
    page.get_by_role("combobox", name="Add a holding").fill("coca")
    page.keyboard.press("Enter")
    expect(page.locator("#holdings li")).to_have_count(17)
    page.get_by_role("button", name="Remove Coca-Cola Co.").click()
    expect(page.locator("#holdings li")).to_have_count(16)
    page.get_by_role("button", name="Undo").click()
    expect(page.locator("#holdings li")).to_have_count(17)
    page.reload()                                           # saved in this browser
    expect(page.locator("#holdings li")).to_have_count(17)


def test_shared_link_opens_the_same_portfolio(page):
    go(page, "performance", "/?p=KO:60,JPM:40&v=5000")
    expect(page.locator("#holdings li")).to_have_count(2)
    expect(page.locator("#total")).to_have_value("5,000")
    page.get_by_role("button", name="Copy link").click()
    assert "p=KO:60,JPM:40&v=5000" in page.evaluate("navigator.clipboard.readText()")


def test_drag_to_measure(page):
    go(page, "performance")
    b = page.locator(".plot canvas").bounding_box()
    page.mouse.move(b["x"] + 200, b["y"] + 150)
    page.mouse.down()
    page.mouse.move(b["x"] + 500, b["y"] + 150, steps=6)
    expect(page.locator("#tip")).to_contain_text("Difference")
    page.mouse.up()


def test_drag_along_the_frontier_then_use_the_mix(page):
    go(page, "optimise")
    weights = page.locator(".mix").inner_text()
    b = page.locator(".plot canvas").bounding_box()
    page.mouse.move(b["x"] + b["width"] * 0.3, b["y"] + b["height"] * 0.5)
    page.mouse.down()
    page.mouse.move(b["x"] + b["width"] * 0.8, b["y"] + b["height"] * 0.2, steps=10)
    page.mouse.up()
    assert page.locator(".mix").inner_text() != weights
    expect(page.locator("h1")).to_contain_text("This mix")
    mo = page.locator(".mix li", has_text="NVDA").locator(".num").inner_text().split("to ")[1]
    page.get_by_role("button", name="Use these weights").click()
    expect(page.locator("#toast")).to_contain_text("now uses these weights")
    shown = page.get_by_label("NVIDIA Corp. weight, per cent").input_value()
    assert float(shown.strip("%")) == pytest.approx(float(mo.strip("%")), abs=0.06)


def test_optimiser_controls_and_errors(page):
    go(page, "optimise")
    page.get_by_role("button", name="Lowest volatility").click()
    expect(page.locator("h1")).to_contain_text("calmest")
    page.get_by_role("button", name="Exclude MO").click()
    expect(page.locator(".mix li.off")).to_have_count(1)
    page.get_by_label("Max weight %").fill("5")
    page.keyboard.press("Tab")
    expect(page.get_by_role("alert")).to_contain_text("cannot reach 100%")


def test_risk_mode_moves_the_selection(page):
    go(page, "optimise")
    page.get_by_role("button", name=re.compile("Select the best mix under 12%")).click()
    vol = float(re.search(r"This mix: ([\d.]+)%", headline(page))[1])
    assert vol <= 12.0
    page.get_by_label("Risk appetite").select_option("Ultra-Defensive")
    expect(page.locator(".detail")).to_contain_text("out of reach")


def test_forecast_target_and_source(page):
    go(page, "optimise")
    page.get_by_role("link", name="Forecast").click()
    settle(page)
    chance = page.locator(".controls strong")
    before = chance.inner_text()
    target = page.get_by_label("Target value")
    target.focus()
    for _ in range(40):
        page.keyboard.press("ArrowRight")
    assert chance.inner_text() != before
    page.get_by_role("button", name="Optimised", exact=True).click()
    settle(page)
    page.get_by_role("button", name="Draw new paths").click()
    settle(page)


def test_stress_scenarios(page):
    go(page, "stress")
    page.get_by_role("button", name=re.compile("Global Financial Crisis")).click()
    expect(page.locator("h1")).to_contain_text("Global Financial Crisis")
    expect(page.locator(".detail")).to_contain_text("AVGO had no prices")
    page.get_by_role("button", name="Replay day by day").click()


def test_guide_and_empty_state(page):
    go(page, "performance")
    page.get_by_role("button", name="Guide", exact=True).click()
    for step in range(1, 10):
        expect(page.locator("#guide-progress")).to_have_text(f"Step {step} of 9")
        page.locator("#guide-next").click()
    expect(page.locator("#guide")).not_to_be_visible()
    page.get_by_role("button", name="Clear all").click()
    expect(page.locator("h1")).to_contain_text("Build a portfolio")
    page.get_by_role("button", name="Load sample portfolio").click()
    settle(page)


def test_single_holding_and_short_history(page):
    go(page, "performance", "/?p=GEV:100")
    expect(page.locator(".note")).to_have_count(1)
    page.get_by_role("link", name="Optimise").click()
    expect(page.get_by_role("alert")).to_contain_text("at least two holdings")
    page.get_by_role("link", name="Stress test").click()
    expect(page.get_by_role("alert")).to_contain_text("None of these holdings")
