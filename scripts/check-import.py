"""Optional end-to-end check for the local offline HTML. Uses synthetic data only."""
import json
import os
from pathlib import Path
import sys

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
HTML = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else ROOT / "dist" / "board.html"
SAMPLE = ROOT / "examples" / "import.xlsx"


def check(page):
    errors = []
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
    page.select_option("#swSeed", "demo")
    # Restore an earlier 0.9 event log without changing the original key.
    journal = [dict(actor="test", revision=1, recorded_at="2026-01-01T00:00:00Z",
                    command=dict(type="forecast", id="E2", eta=210))]
    page.evaluate("log => localStorage.setItem('OpenFactoryAPS.v09.demo', log)", json.dumps(journal))
    page.reload()
    assert "12:40" in page.locator("#swContent tbody tr:last-child").inner_text()
    assert json.loads(page.evaluate("localStorage.getItem('OpenFactoryAPS.v09.demo')")) == journal
    page.select_option("#swSeed", "blank")
    click("tab", "excel")
    with page.expect_download() as download:
        click("cat-template")
    assert download.value.path().read_bytes() == SAMPLE.read_bytes()
    page.set_input_files("#catFile", str(SAMPLE))
    click("cat-preview")
    assert page.locator("#catPreview > .card > .swScroll tbody tr").count() == 14
    assert "更新 0" in page.locator("#swTools").inner_text()
    click("cat-commit")
    assert page.locator(".swBar").count() == 14
    click("tab", "excel")
    click("cat-example")
    click("cat-preview")
    assert page.locator("[data-op=cat-commit]").is_disabled()
    assert "更新 1" in page.locator("#swTools").inner_text()
    click("tab", "master")
    click("master", "EG2")
    page.fill("#swDuration", "25")
    click("saveMaster")
    click("tab", "routes")
    click("cat-editRoute")
    page.select_option("#catRev4", "2")
    click("cat-checkRoute")
    click("cat-commit")
    click("cat-useRoute")
    assert page.input_value("#catUse") == "MOD-A:2"
    page.fill("#catId", "OF101")
    page.fill("#catTicket", "S102")
    for i, code in enumerate(["BLUE", "RED", "TERM", "SUB"]):
        page.select_option(f"#catLot{i}", "ST-" + code)
    page.fill("#catSets", "3")
    click("cat-checkOrder")
    assert "残量不足" in page.locator("#swMessage").inner_text()
    page.fill("#catSets", "1")
    click("cat-checkOrder")
    page.fill("#catTicket", "S103")
    assert page.locator("#catPreview section").count() == 0
    click("cat-checkOrder")
    click("cat-commit")
    page.reload()
    assert page.locator(".swBar").count() == 21
    for order, ver in [("OF100", 1), ("OF101", 2)]:
        click("work", order + "-1-E")
        assert f"第 {ver} 版" in page.locator(".swSummary").inner_text()
    assert not errors and not requests, (errors, requests)
    print("Passed import, duplicate handling, insufficient stock, version pins and offline reload")


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv("APS_CHROMIUM"), headless=True)
        try:
            check(browser.new_page(locale="ja-JP"))
        finally:
            browser.close()
