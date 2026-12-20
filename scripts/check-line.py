"""Offline user journeys for reels and serialized units, using synthetic records."""
import json
import os
from pathlib import Path
import sys
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
HTML = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else ROOT / "dist" / "board.html"


def check(page):
    errors, requests = [], []
    page.on("dialog", lambda d: d.accept())
    page.on("pageerror", lambda err: errors.append(str(err)))
    page.on("request", lambda r: requests.append(r.url) if r.url.startswith("http") else None)
    page.set_default_timeout(4500)

    def snapshot(name):
        if out := os.getenv("APS_SHOTS"):
            page.screenshot(path=str(Path(out) / (name + ".png")), full_page=True)

    def click(action, key=None):
        selector = f'[data-op="{action}"]'
        if key is not None:
            selector += f'[data-id="{key}"]'
        page.locator("#workshop " + selector).first.click()
        assert not page.locator(".swAlert").count(), page.locator("#swMessage").inner_text()
        assert not errors, errors

    def log():
        raw = page.evaluate("localStorage.getItem('OpenFactoryAPS.v24.line')")
        return json.loads(raw or "[]")

    page.goto(HTML.as_uri())
    page.select_option("#swSeed", "line")
    click("tr-root", "RED-01")
    assert page.locator(".mtBar").count() == 4
    assert "1,195" in page.locator(".mtMetrics").inner_text()
    snapshot("reel")
    page.fill("#trPoint", "10800")
    page.press("#trPoint", "Enter")
    assert "切断ロス" in page.locator("#trPath").inner_text()
    for pos, result in [(10799, "SN-1001"), (10800, "切断ロス"), (10804, "切断ロス"),
                        (10805, "C1-2"), (12000, "元巻に残っています")]:
        page.fill("#trPoint", str(pos))
        click("tr-search")
        assert result in page.locator("#trPath").inner_text(), pos
    click("tr-spot", 10800)
    snapshot("kerf")
    click("tr-spot", 10000)
    click("tr-unit", "SN-1001")
    assert "PIN-A#1" in page.locator(".mtEvent").inner_text()
    snapshot("built")
    page.fill("#trFind", "SN-9999")
    assert page.locator("#trNone").is_visible()
    assert not page.locator("#trDetail").is_visible()
    assert not page.locator("[data-op=tr-order]").is_visible()
    page.fill("#trFind", "SN-1001")
    click("tr-unit", "SN-1001")
    click("tr-order")
    page.fill("#trId", "R1")
    page.fill("#trDue", "09:16")
    page.fill("#trReason", "端子の交換")
    click("tr-preview")
    assert "09:15" in page.locator("#trPreview").inner_text()
    assert "9 分超過" in page.locator("#trPreview").inner_text()
    page.fill("#trDue", "10:00")
    page.fill("#trReason", "検査後の端子交換")
    assert not page.locator("[data-op=tr-apply]").count()
    click("tr-preview")
    click("tr-apply")
    click("start")
    page.click("[data-op=finish]")
    assert "位置ごと" in page.locator("#swMessage").inner_text()
    assert len(log()) == 2
    for i, grade in enumerate(["good", "good", "hold"]):
        page.select_option(f"#trGrade{i}", grade)
    snapshot("recover")
    click("finish")
    click("tab", "units")
    assert "分解済" in page.locator(".mtBody").inner_text()
    click("tr-order")
    page.fill("#trId", "A2")
    page.fill("#trReason", "許可済みの端子Bに交換")
    assert not page.locator("#trInput2 option[value=PIN-C]").count()
    assert not page.locator("#trInput2 option[value=R1-3]").count()
    assert page.input_value("#trInput0") == "R1-1"
    page.select_option("#trInput2", "PIN-B")
    click("tr-preview")
    assert "端子A → 端子B" in page.locator("#trPreview").inner_text()
    snapshot("replacement")
    click("tr-apply")
    assert "端子A → 端子B" in page.locator("#swContent").inner_text()
    click("start")
    assert log()[-1]["command"]["offsets"] == {"R1-1": 0, "R1-2": 0}
    click("finish")
    page.reload()
    click("tab", "units")
    assert page.locator(".mtEvent").count() == 3
    assert "PIN-B#1" in page.locator(".mtEvent.current").inner_text()
    assert "PIN-A#1" in page.locator(".mtEvent").last.inner_text()
    snapshot("assembly")
    click("lot", "A2-1")
    for key in ["A2-1", "PIN-B"]:
        page.select_option("#swLotPick", key)
        actual = page.locator("#swContent section").nth(1 if key == "A2-1" else 2)
        assert "端子B" in actual.inner_text() and "標準 端子A" in actual.inner_text()
    click("tab", "units")
    page.fill("#trFind", "PIN-A#1")
    assert page.locator(".mtFind + button").is_visible()
    click("tab", "wires")
    click("tr-root", "RED-01")
    assert page.locator("#trPath tbody tr").count() == 6
    click("lot", "R1-1")
    upstream = page.locator("#swContent section").nth(1).inner_text()
    assert "RED-01" in upstream and "BLUE-01" not in upstream and "PIN-A" not in upstream
    page.set_viewport_size({"width": 390, "height": 920})
    for tab in ["wires", "units"]:
        click("tab", tab)
        assert page.evaluate("document.documentElement.scrollWidth") <= 390, tab
        snapshot("mobile-" + tab)
    page.set_viewport_size({"width": 1280, "height": 900})
    click("tab", "work")
    click("addWork")
    page.fill("#swWorkId", "A9")
    page.fill("#swTicket", "WO-102")
    page.select_option("#swProc", "ASM")
    for i, key in enumerate(["RED-01", "BLUE-01", "PIN-B"]):
        page.select_option(f"#swNeed{i}", key)
    click("saveJob")
    page.fill("#trSerial", "SN-1002")
    page.fill("#trReason", "端子Bを採用")
    click("start")
    click("finish")
    click("tab", "units")
    click("tr-unit", "SN-1001")
    click("tr-order")
    page.fill("#trFind", "SN-1002")
    assert not page.locator("#trDetail").is_visible()
    assert not page.locator("#trOrder").count()
    click("tr-unit", "SN-1002")
    click("tr-order")
    page.fill("#trId", "R2")
    page.fill("#trReason", "端子の確認")
    click("tr-preview")
    click("tr-apply")
    click("start")
    page.reload()
    click("tab", "work")
    click("work", "R2")
    for i, grade in enumerate(["good", "good", "scrap"]):
        page.select_option(f"#trGrade{i}", grade)
    click("finish")
    assert "SN-1002" in page.locator("#trDetail h2").first.inner_text()
    click("tr-order")
    assert not page.locator("#trInput2 option[value=R2-3]").count()
    assert not errors and not requests, (errors, requests)
    print("Passed coordinate boundaries, dismantling, substitution, reuse, reload, per-core lineage and mobile widths")


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv("APS_CHROMIUM"), headless=True)
        check(browser.new_page(viewport={"width": 1440, "height": 960}, locale="ja-JP"))
        browser.close()
