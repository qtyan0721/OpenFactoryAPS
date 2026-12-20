"""Optional end-to-end check for the local offline HTML. Uses synthetic data only."""
import json
import os
from pathlib import Path
import sys

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
HTML = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else ROOT / "dist" / "board.html"


def check(page):
    errors, confirmations = [], []
    page.on("dialog", lambda d: (confirmations.append(d.message), d.accept()))
    requests = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("request", lambda r: requests.append(r.url) if r.url.startswith("http") else None)
    page.set_default_timeout(6000)

    def click(action, key=None):
        selector = f'[data-op="{action}"]'
        if key:
            selector += f'[data-id="{key}"]'
        page.locator("#workshop " + selector).first.click()

    page.goto(HTML.as_uri())

    def snapshot(name):
        if out := os.getenv("APS_SHOTS"):
            page.screenshot(path=str(Path(out) / (name + ".png")), full_page=True)

    def journal():
        return json.loads(page.evaluate("localStorage.getItem('OpenFactoryAPS.v25.ready')") or "[]")

    page.evaluate("localStorage.setItem('OpenFactoryAPS.v24.ready','[]')")
    page.select_option("#swSeed", "ready")
    click("tab", "capacity")
    click("cap-sample")
    assert not journal()
    assert "試算中" in page.locator(".capPreview").inner_text()
    snapshot("preview")
    click("cap-group", "resources")
    page.select_option("#cProcess", "EPI")
    assert page.input_value("#cSkill") == "EPI" and page.is_checked("#cAlt7")
    click("cap-group", "priority")
    page.select_option("#cJob", "E2")
    assert page.input_value("#cFamily") == "B" and page.is_checked("#cUrgent")
    click("cap-apply")
    assert len(journal()) == 1
    click("tab", "board")
    assert "汎用機 01" in page.locator(".swSummary").inner_text()
    assert page.locator(".swSetup").count() == 1
    assert page.locator(".swClosed").count() >= 2
    click("focus", "E1")
    snapshot("shifts")
    click("cap-compare")
    assert page.locator(".capCard tbody tr").count() == 4
    snapshot("compare")
    click("cap-choose", "mix")
    assert page.input_value("#swMethod") == "mix" and len(journal()) == 1
    page.select_option("#swMethod", "base")
    click("issue")
    page.locator('#guiIssue button[value="issue"]').click()
    page.locator('#guiIssue').wait_for(state='detached')
    assert len(journal()) == 2
    click("tab", "capacity")
    click("cap-group", "priority")
    page.select_option("#cJob", "E2")
    page.check("#cPin")
    click("cap-add", "overrides")
    click("cap-apply")
    click("tab", "board")
    assert page.locator('.swBar[data-id="E2"]').get_attribute("draggable") is None
    click("work", "E2")
    click("start")
    assert journal()[-1]["command"]["assigned"]["lane"] == 7
    page.fill("#swEnd", "09:05")
    click("finish")
    click("focus", "E1")
    assert "09:05" in page.locator(".swSummary").inner_text()
    click("tab", "loads")
    assert "負荷率" in page.locator("#swContent").inner_text()
    snapshot("loads")
    click("tab", "board")
    bar = page.locator('.swBar[data-id="E1"]').bounding_box()
    x, y = bar["x"] + 8, bar["y"] + 12
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x + 95, y, steps=12)
    page.mouse.up()
    assert "開始下限" in confirmations[-1], confirmations
    edited = next(o for o in journal()[-1]["command"]["rules"]["overrides"] if o["id"] == "E1")
    assert edited["earliest"] > 65 and edited["earliest"] % 5 == 0
    assert edited["family"] == "A"
    page.reload()
    assert page.locator(".swBar.done").count() == 1
    assert page.evaluate("localStorage.getItem('OpenFactoryAPS.v24.ready')") == "[]"
    click("tab", "capacity")
    page.set_viewport_size({"width": 390, "height": 850})
    for key in ["calendar", "resources", "setup", "priority"]:
        click("cap-group", key)
        assert page.evaluate("document.documentElement.scrollWidth") <= 390, key
    assert not errors and not requests, (errors, requests)
    print("Passed preview, comparison, issue, pin, setup, actuals, loads, drag, migration and offline reload")


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv("APS_CHROMIUM"), headless=True)
        check(browser.new_page(viewport={"width": 1440, "height": 1080}, locale="ja-JP"))
        browser.close()
