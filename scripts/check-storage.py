"""Regression tests for large backups and local storage migration."""
import json
import os
from pathlib import Path
import sys
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
HTML = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else ROOT / "dist" / "board.html"


def record(i, command):
    return dict(revision=i, recorded_at="2026-01-01T00:00:00Z", actor="test", command=command)


def check(page):
    page.set_default_timeout(15000)
    page.on("dialog", lambda d: d.accept())
    page.goto(HTML.as_uri())
    page.select_option("#swSeed", "demo")
    old = json.dumps([record(1, dict(type="forecast", id="E2", eta=210))])
    page.evaluate("s=>localStorage.setItem('OpenFactoryAPS.v24.demo',s)", old)
    page.add_init_script("""const put = Storage.prototype.setItem;
        Storage.prototype.setItem = function(k,v){
          if(k==='OpenFactoryAPS.v25.demo') throw new DOMException('Full','QuotaExceededError');
          return put.call(this,k,v);
        };""")
    page.reload()
    assert "読取専用" in page.locator("#swTools").inner_text()
    assert "12:40" in page.locator("#swContent tbody tr:last-child").inner_text()
    page.click("[data-op=settings]")
    with page.expect_download() as dl:
        page.click("#swSettings [data-op=export]")
    assert json.loads(dl.value.path().read_bytes())["log"] == json.loads(old)
    page.select_option("#swSeed", "blank")
    stops = [dict(lane=0, start=i*2, end=i*2+1, reason="test") for i in range(400)]
    event = dict(type="rules", rules=dict(stops=stops))
    backup = dict(schema="aps.workshop.backup.v1", seed="blank",
                  log=[record(i+1, event) for i in range(120)])
    large = json.dumps(backup, indent=2).encode()
    assert len(large) > 6_000_000

    def restore(raw):
        page.set_input_files("#swImport", dict(name="backup.json", mimeType="application/json", buffer=raw))
        page.locator("#swTools").filter(has_text="更新 120").wait_for()

    restore(large)
    with page.expect_download() as dl:
        page.click("#swSettings [data-op=export]")
    compact = dl.value.path().read_bytes()
    assert len(compact) < 4*1024*1024 and json.loads(compact) == backup
    page.click("#swSettings [data-op=reset]")
    assert "更新 0" in page.locator("#swTools").inner_text()
    restore(compact)
    page.reload()
    assert "更新 120" in page.locator("#swTools").inner_text()
    print("Verified read-only migration and roundtrip", len(large), len(compact), "bytes")


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv("APS_CHROMIUM"), headless=True)
        check(browser.new_page())
        browser.close()
