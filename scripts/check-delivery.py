"""Exercise the packaged receipt-delay scenario, including persistence and recovery."""
import json
import os
from pathlib import Path
import sys

from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parents[1]
HTML = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else ROOT / "dist" / "board.html"


def check(page, width):
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("dialog", lambda d: d.accept())
    page.set_default_timeout(30000)
    page.goto(HTML.as_uri())
    page.select_option("#swSeed", "delivery")
    page.locator("#dlResult").wait_for()

    def click(op, key=None):
        selector = f'[data-op="{op}"]'
        if key is not None:
            selector += f'[data-id="{key}"]'
        page.locator(selector).first.click()
        assert not page.locator("#swMessage.swAlert").count(), page.inner_text("#swMessage")

    def log():
        return page.evaluate("JSON.parse(localStorage.getItem('OpenFactoryAPS.v21.delivery')||'[]')")

    def result():
        return page.inner_text("#dlResult")

    assert "10:00" in result() and not log()
    click("dl-plus")
    assert "90 分遅れ" in result() and "35 分遅れ" in result()
    assert "その他の変動" in result() and "余裕なし" in result() and not log()
    assert page.evaluate("document.documentElement.scrollWidth<=window.innerWidth")
    if os.getenv("APS_SHOTS"):
        page.screenshot(path=Path(os.environ["APS_SHOTS"]) / f"delivery-{width}.png", full_page=True)
    page.fill("#dlAt", "10:20")
    assert page.is_disabled("[data-op=dl-save]") and "90 分遅れ" not in result()
    click("dl-reset")
    assert not log() and "10:00" in result()
    page.fill("#dlAt", "10:30")
    click("dl-trial")
    click("dl-save")
    assert log()[0]["command"]["at"] == 150
    page.reload()
    page.locator("#dlPage").wait_for()
    assert "90 分遅れ" in result() and "登録済み" in result()
    page.select_option("#dlOrder", "H102")
    page.fill("#dlShip", "5")
    click("dl-terms")
    assert "25 分遅れ" in result()
    page.fill("#dlClock", "10:31")
    click("dl-time")
    assert "見込未定" in result() and "入荷遅れ" in result()
    page.fill("#dlAt", "11:00")
    click("dl-trial")
    click("dl-save")
    assert "入荷遅れ・" not in result()
    click("inbound")
    click("mrp-receive", "IN-101")
    page.fill("#mrpLot", "RED-X")
    page.fill("#mrpQty", "1000")
    click("mrp-post")
    assert "一部受入" in page.inner_text("#mrpPage")
    click("mrp-tab", "finite")
    assert "最早時刻" in page.inner_text("#mrpPage")
    click("tab", "delivery")
    assert "RED-X" in result() and len(log()) == 5
    assert not errors, errors
    print(f"Delivery {width}px OK / preview, commit, terms, overdue, recovery and receipt")


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv("APS_CHROMIUM"))
        for width in (1366, 390):
            page = browser.new_page(viewport={"width": width, "height": 900})
            check(page, width)
            page.close()
        browser.close()
