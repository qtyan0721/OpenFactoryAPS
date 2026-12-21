"""End-to-end offline export and restore. Only uses synthetic records."""
import json
import os
from pathlib import Path
import sys

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
HTML = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else ROOT / "dist" / "board.html"


def exercise(browser, width):
    page = browser.new_page(viewport={"width": width, "height": 960}, accept_downloads=True)
    page.set_default_timeout(60000)
    errors, dialogs = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))

    def confirm(dialog):
        dialogs.append(dialog.message)
        if "分割記録" in dialog.message and len(dialogs) == 1:
            dialog.dismiss()
        else:
            dialog.accept()

    page.on("dialog", confirm)
    page.goto(HTML.as_uri())
    page.select_option("#swSeed", "ready")
    key = "OpenFactoryAPS.v25.ready"
    events = [dict(type="mrp_time", at=i) for i in range(1, 101)]
    events.append(dict(type="start", id="G1", at=100))
    rows = [dict(actor="試験", revision=i, recorded_at="2026-12-21T00:00:00Z", command=c)
            for i, c in enumerate(events, 1)]
    page.evaluate("([k,v])=>localStorage.setItem(k,JSON.stringify(v))", [key, rows])
    page.reload()
    page.locator("#swTools").filter(has_text="更新 101").wait_for()
    page.click("[data-op=settings]")
    assert "完了用 1 件" in page.inner_text(".jhMeters")
    page.click("[data-op=split]")
    files = []
    for i in range(2):
        with page.expect_download() as dl:
            page.locator("[data-op=download-part]").nth(i).click()
        files.append(dict(name=dl.value.suggested_filename, mimeType="application/json",
                          buffer=dl.value.path().read_bytes()))
    assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
    page.evaluate("k=>localStorage.removeItem(k)", key)
    page.reload()
    page.click("[data-op=settings]")
    page.set_input_files("#swImport", files[1:])
    page.locator("#swMessage").filter(has_text="不足").wait_for()
    bad = json.loads(files[1]["buffer"])
    bad["log"][0]["command"]["at"] += 1
    page.set_input_files("#swImport", [files[0], {**files[1], "buffer": json.dumps(bad).encode()}])
    page.wait_for_function("!document.querySelector('#workshop').inert")
    assert not dialogs and page.evaluate("k=>localStorage.getItem(k)", key) is None
    page.set_input_files("#swImport", files[::-1])
    page.wait_for_function("!document.querySelector('#workshop').inert")
    assert len(dialogs) == 1 and page.evaluate("k=>localStorage.getItem(k)", key) is None
    page.set_input_files("#swImport", files[::-1])
    page.locator("#swTools").filter(has_text="更新 101").wait_for()
    assert len(dialogs) == 2 and page.evaluate("k=>JSON.parse(localStorage.getItem(k))", key) == rows
    page.reload()
    page.click('[data-op="tab"][data-id="work"]')
    page.locator('[data-op="work"][data-id="G1"]').first.click()
    page.click("[data-op=finish]")
    page.locator("#swTools").filter(has_text="更新 102").wait_for()
    assert page.evaluate("k=>JSON.parse(localStorage.getItem(k)).at(-1).command.type", key) == "finish"
    assert not errors, errors
    page.close()
    print(width, "px: incomplete, altered, cancelled, restored, restarted and finished")


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv("APS_CHROMIUM"), headless=True)
        for size in (1366, 390):
            exercise(browser, size)
        browser.close()
