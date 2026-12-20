"""Exercise synthetic assembly, repair, containment and impact on the packaged UI."""
from pathlib import Path
import os
import sys
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
HTML = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else ROOT / "dist" / "board.html"


def exercise(p):
    errors = []
    p.on("pageerror", lambda e: errors.append(str(e)))
    p.on("dialog", lambda d: d.accept())
    p.set_default_timeout(4000)
    p.goto(HTML.as_uri())
    p.select_option("#swSeed", "service")
    assert not errors, errors

    def click(op, key=None, err=False):
        selector = f'#workshop [data-op="{op}"]'
        if key:
            selector += f'[data-id="{key}"]'
        p.locator(selector).first.click()
        assert not errors, errors
        assert bool(p.locator(".swAlert").count()) == err, (op, p.locator("#swMessage").inner_text())

    def shot(name):
        if out := os.getenv("APS_SHOTS"):
            p.screenshot(path=str(Path(out) / (name + ".png")), full_page=True)

    assert "PCB-0742" in p.locator(".auTree").inner_text()
    assert "1.3" in p.locator(".auTree").inner_text()
    shot("service")
    click("tr-needs")
    assert "不足" in p.locator(".auPanel").inner_text() and "Q9-1" in p.locator(".auPanel").inner_text()
    shot("needs")
    click("tr-impact")
    click("tr-exampleImpact")
    assert "SYS-1001" in p.locator("#trResults").inner_text()
    p.fill("#trImpact", "PIN-A#1")
    p.press("#trImpact", "Enter")
    assert p.locator("#trResults tbody tr").count() == 2
    click("tr-unit", "SYS-1001")
    click("tr-partial")
    p.fill("#trId", "D1")
    p.fill("#trReason", "基板の交換")
    click("tr-preview", err=True)
    p.check('.auRemove[value="2"]')
    click("tr-preview")
    assert "取外し" in p.locator("#trPreview").inner_text()
    p.check('.auRemove[value="1"]')
    assert not p.locator('[data-op="tr-apply"]').count()
    p.uncheck('.auRemove[value="1"]')
    click("tr-preview")
    shot("partial")
    click("tr-apply")
    click("start")
    click("finish", err=True)
    assert p.locator('[id^="trGrade"]').count() == 1
    p.select_option("#trGrade1", "hold")
    click("finish")
    assert "部分分解済" in p.locator("#trDetail").inner_text()
    click("tr-order")
    assert p.locator("#trInput0").is_hidden() and p.input_value("#trInput0") == "D1-1"
    assert not p.locator("#trInput1 option[value='D1-2']").count()
    assert p.locator("#trInput1 option").nth(1).get_attribute("value") == "BOARD-B"
    p.select_option("#trInput1", "BOARD-B")
    p.fill("#trId", "B1")
    p.fill("#trReason", "許可済みの制御基板Bを使用")
    click("tr-preview")
    assert all(k in p.locator("#trPreview").inner_text() for k in ("D1-1", "BOARD-B", "PCB-0801", "D1-3"))
    shot("rebuild")
    click("tr-apply")
    click("start")
    click("finish")
    p.reload()
    click("tab", "units")
    assert "PCB-0801" in p.locator(".auTree").inner_text()
    assert "PCB-0742" not in p.locator(".auTree").inner_text()
    shot("service-after")
    click("tr-impact")
    click("tr-exampleImpact")
    assert "取外済" in p.locator("#trResults").inner_text()
    shot("impact")
    p.fill("#trImpact", "PCB-0801")
    assert not p.locator("#trResults table").count()
    click("tr-lookup")
    assert "現構成 1" in p.locator("#trResults").inner_text()
    p.set_viewport_size({"width": 390, "height": 860})
    for op in ["tr-needs", "tr-backUnit", "tr-partial"]:
        click(op)
        assert p.evaluate("document.documentElement.scrollWidth") <= 390
    assert not errors, errors
    print("Service: part pick, history, retained WIP, expiry, grading, impact, shortage and small layout OK")


if __name__ == "__main__":
    with sync_playwright() as pw:
        b = pw.chromium.launch(executable_path=os.getenv("APS_CHROMIUM"), headless=True)
        exercise(b.new_page(viewport={"width": 1440, "height": 970}, locale="ja-JP"))
        b.close()
