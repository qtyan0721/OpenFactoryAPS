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
    page.set_default_timeout(5000)

    def click(action, key=None):
        selector = f'[data-op="{action}"]'
        if key:
            selector += f'[data-id="{key}"]'
        page.locator("#workshop " + selector).first.click()

        assert not page.locator(".swAlert").count(), page.locator("#swMessage").inner_text()

    page.goto(HTML.as_uri())

    def snapshot(name):
        if out := os.getenv("APS_SHOTS"):
            page.screenshot(path=str(Path(out) / (name + ".png")), full_page=True)

    def log():
        raw = page.evaluate("localStorage.getItem('OpenFactoryAPS.v25.ready')")
        return json.loads(raw or "[]")

    page.select_option("#swSeed", "ready")
    click("tab", "runs")
    assert page.input_value("#frCode") == "RCP01"
    click("fr-saveRecipe")
    assert len(log()) == 1
    click("fr-preview")
    assert "120 → 60 分" in page.locator("#frPreview").inner_text()
    assert page.locator(".frDiff tbody tr").count() == 4
    effect = page.locator(".frDiff tbody tr").filter(has_text="Q2").inner_text()
    assert "11:10" in effect and "10:45" in effect and "-25 分" in effect
    snapshot("fr-preview")
    page.locator(".frPos").last.fill("3")
    assert not page.locator("[data-op=fr-commit]").count()
    click("fr-preview")
    click("fr-commit")
    assert page.locator(".frSlot.product").count() == 2
    assert page.locator(".frSlot.free").count() == 4
    snapshot("fr-run")
    click("tab", "board")
    assert page.locator(".swBar").count() == 13
    assert page.locator(".swBaseline").count() == 14
    assert "RUN01" in page.locator(".swBar[data-id=E1]").inner_text()
    snapshot("fr-board")
    click("tab", "loads")
    cells = page.locator("#swContent tbody tr").filter(has_text="成長炉").locator("td")
    assert cells.nth(3).inner_text() == "120" and cells.nth(6).inner_text() == "60"
    click("tab", "board")
    click("cap-compare")
    assert page.locator(".capCard tbody tr").count() == 4
    click("issue")
    page.locator('#guiIssue button[value="issue"]').click()
    page.locator('#guiIssue').wait_for(state='detached')
    assert log()[-1]["command"]["snapshot"]["version"] == "workshop-12"
    assert page.locator(".swBaseline").count() == 13
    click("work", "E2")
    assert not page.locator("[data-op=start]").count()
    click("fr-open", "RUN01")
    click("fr-start")
    page.fill("#frEta", "09:30")
    click("fr-eta")
    assert "09:30" in page.locator(".frRun").inner_text()
    page.select_option("#frGrade1", "good")
    page.select_option("#frGrade3", "hold")
    page.fill("#frEnd", "09:15")
    snapshot("fr-grade")
    click("fr-finish")
    assert "保留 1 枚" in page.locator(".frNote").inner_text()
    click("tab", "board")
    assert page.locator(".swBar.done").count() == 1
    assert "D2" in page.locator(".swBlockers").inner_text()
    assert page.locator(".swBar[data-id=D1]").count() == 1
    click("tab", "runs")
    click("fr-tab", "search")
    page.fill("#frQuery", "WF-002")
    assert page.locator("#frMatches tbody tr").count() == 1
    click("lot", "E2-1")
    assert "WF-002" in page.locator(".frNote").inner_text()
    assert "WAF-2" in page.locator("#swContent section").nth(1).inner_text()
    assert "WAF-1" not in page.locator("#swContent section").nth(1).inner_text()
    page.fill("#swPass", "1")
    page.fill("#swWhy", "再検査")
    click("disposition")
    assert not page.locator(".swBlockers").count()
    page.reload()
    click("tab", "runs")
    assert "良品 2 枚" in page.locator(".frNote").inner_text()
    page.set_viewport_size({"width": 390, "height": 900})
    for key in ["queue", "search", "recipe", "new"]:
        click("fr-tab", key)
        assert page.evaluate("document.documentElement.scrollWidth") <= 390, key
    page.set_viewport_size({"width": 1360, "height": 980})
    page.select_option("#swSeed", "blank")
    click("tab", "excel")
    page.set_input_files("#catFile", str(ROOT / "examples" / "import.xlsx"))
    click("cat-preview")
    click("cat-commit")
    click("tab", "runs")
    page.fill("#frCode", "EG-R")
    page.fill("#frName", "エピ成長 試験")
    page.select_option("#frMaster", "EG2/1")
    click("fr-saveRecipe")
    assert page.locator(".frPick").count() == 2
    page.fill("#frId", "RUN-X")
    for n in range(2):
        page.locator(".frPick").nth(n).check()
        page.locator(".frWafer").nth(n).fill(f"X-{n + 1}")
    click("fr-preview")
    click("fr-commit")
    click("fr-start")
    click("lot", "ST-SUB")
    assert "X-1" in page.locator(".frNote").inner_text()
    assert "X-2" in page.locator(".frNote").inner_text()
    assert "消費済　2 枚" in page.locator("#swContent section").first.inner_text()
    assert not errors and not requests, (errors, requests)
    print("Passed furnace preview, capacity, snapshots, operation, disposition, wafer trace, reload and imported orders")


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv("APS_CHROMIUM"), headless=True)
        check(browser.new_page(viewport={"width": 1440, "height": 960}, locale="ja-JP"))
        browser.close()
