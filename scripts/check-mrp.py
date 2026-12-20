"""End-to-end local MRP UI checks against the bundled Rust engine."""
import csv
import io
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
    dialogs = []

    def respond(dialog):
        dialogs.append(dialog.message)
        if "端末データを置き換え" in dialog.message or "予定外の別の受入" in dialog.message:
            dialog.dismiss()
        else:
            dialog.accept()

    page.on("dialog", respond)
    page.set_default_timeout(25000)
    page.goto(HTML.as_uri())
    page.select_option("#swSeed", "mrp")
    page.locator("#mrpResult").wait_for()

    def snap(name):
        assert page.evaluate("document.documentElement.scrollWidth<=window.innerWidth")
        if os.getenv("APS_SHOTS"):
            page.screenshot(path=Path(os.environ["APS_SHOTS"]) / f"mrp-{name}-{width}.png", full_page=True)

    def click(op, key=None, invalid=False):
        selector = f'[data-op="mrp-{op}"]'
        if key is not None:
            selector += f'[data-id="{key}"]'
        page.locator(selector).first.click()
        assert bool(page.locator("#swMessage.swAlert").count()) == invalid, page.inner_text("#swMessage")

    def log():
        return json.loads(page.evaluate("localStorage.getItem('OpenFactoryAPS.v22.mrp')") or "[]")

    assert "1,500 mm" in page.inner_text("#mrpResult")
    assert "始業の30分前" in page.inner_text("#mrpResult")
    snap("report")
    click("detail", "RED")
    assert "H101 / G @R" in page.inner_text("#mrpDetail")
    with page.expect_download() as export:
        click("csv")
    with io.StringIO(export.value.path().read_text(encoding="utf-8-sig")) as stream:
        data = list(csv.reader(stream))
    assert len(data) == 4 and data[2][1] == "RED" and data[2][6:9] == ["4000", "1500", "2000"]
    click("tab", "edit")
    snap("edit")
    click("trial")
    assert page.locator("#mrpSave").is_disabled()
    page.fill("#mr1Qty", "5")
    click("trial")
    assert not log() and "2,500 mm" in page.inner_text("#mrpTrial")
    page.fill("#mr1Qty", "0")
    assert page.locator("#mrpSave").is_disabled() and not page.inner_text("#mrpTrial")
    click("trial", invalid=True)
    assert not log()
    page.fill("#mr1Qty", "4")
    click("add", "item")
    page.fill("#mr7Id", "SPARE")
    page.select_option("#mr7Code", "CASE")
    page.fill("#mr7Qty", "7")
    click("trial")
    click("save")
    assert len(log()) == 1 and "SPARE" in page.inner_text("#mrpResult")
    click("propose", "RED|180")
    assert page.input_value("#mrpQty") == "2000" and page.input_value("#mrpAt") == "11:00"
    click("post")
    assert log()[-1]["command"]["id"] == "IN-003"
    click("receive", "IN-003")
    page.fill("#mrpLot", "R-02")
    page.click("[data-op=settings]")
    page.click("[data-op=reset]")
    assert "端末データを置き換え" in dialogs[-1] and page.input_value("#mrpLot") == "R-02"
    page.click("[data-op=settings]")
    page.fill("#mrpQty", "2001")
    click("post", invalid=True)
    assert len(log()) == 2
    page.fill("#mrpQty", "1500")
    page.fill("#mrpAt", "09:00")
    click("post")
    assert len(log()) == 3 and "一部受入" in page.inner_text("#mrpPage")
    snap("supply")
    click("reschedule", "IN-003")
    page.fill("#mrpAt", "+1 08:20")
    click("post")
    click("cancel", "IN-003")
    assert len(log()) == 5
    page.reload()
    click("tab", "supply")
    assert "R-02" in page.inner_text("#mrpPage") and "取消 500" in page.inner_text("#mrpPage")
    click("tab", "report")
    click("order", "H102")
    assert page.input_value("#catId") == "H102" and page.input_value("#catSets") == "3"
    assert page.input_value("#catDue") == "16:00" and page.input_value("#catTicket") == "H102"
    page.click('[data-op=tab][data-id=work]')
    page.click('[data-op=newLot]')
    page.fill("#swItem", "赤線")
    page.fill("#swLot", "R-99")
    page.click("[data-op=receive]")
    assert "IN-001" in dialogs[-1] and len(log()) == 5
    page.click('[data-op=inbound]')
    assert "IN-001" in page.inner_text("#mrpPage")
    assert not errors, errors
    print(f"MRP {width}px OK / 5 persisted commands")


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv("APS_CHROMIUM"))
        for width in (1366, 390):
            page = browser.new_page(viewport={"width": width, "height": 900})
            check(page, width)
            page.close()
        browser.close()
