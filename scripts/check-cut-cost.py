"""Acceptance of the economic cutting UI against the packaged WebAssembly."""
from pathlib import Path
import os
import sys
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
HTML = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else ROOT / "dist" / "board.html"


def check(page):
    errors = []
    page.set_default_timeout(25000)
    page.on('dialog', lambda d: d.accept())
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(HTML.as_uri())
    page.select_option("#swSeed", "cutcost")

    def click(op, value=None, fail=False):
        selector = '[data-op="nest-' + op + '"]'
        if value is not None:
            selector += f'[data-id="{value}"]'
        page.locator(selector).first.click()
        assert not errors, errors
        assert bool(page.locator('.swAlert').count()) == fail, (op, page.inner_text('#swMessage'))

    def shot(name):
        if path := os.getenv("APS_SHOTS"):
            page.screenshot(path=str(Path(path) / (name + ".png")))

    assert page.input_value('#nxCompareMode') == 'yen'
    assert page.input_value('#nxPenalty2') == '80'
    shot('terms')
    click("compare")
    assert '6,390.25 円' in page.inner_text('.ncLedger')
    assert page.locator('.nxChoices button').count() == 4
    assert page.locator('.ncLane').count() == 2
    assert '100 円 削減' in page.inner_text('#nxOutput')
    shot('parallel')
    click('pick', '3')
    assert '6,490.25 円' in page.inner_text('.ncLedger')
    assert '2 分遅れ' in page.inner_text('#nxOutput')
    page.check('#nxStrict')
    assert not page.locator('[data-op="nest-apply"]').count()
    click('compare')
    assert '6,767.5 円' in page.inner_text('.nxChoices') and '遅れ 1 件' not in page.inner_text('.nxChoices')
    page.fill('#nxD1', '08:01')
    click('compare', fail=True)
    assert '納期内' in page.inner_text('#swMessage')
    page.fill('#nxD1', '08:16')
    page.uncheck('#nxStrict')
    page.fill('#nxCredit', '101')
    click('compare', fail=True)
    page.fill('#nxCredit', '85')
    page.select_option('#nxAltLane1', '2')
    click('compare', fail=True)
    click('drop-machine', '1')
    click('compare')
    assert '6,490.25 円' in page.inner_text('.ncLedger')
    click('add-machine')
    click('compare', fail=True)
    page.select_option('#nxAltLane2', '8')
    page.fill('#nxAltCut2', '4')
    page.fill('#nxAltRate2', '18')
    page.locator('.nxPaste summary').click()
    page.fill('#nxPaste', 'BAD\t123\t1\t08:16\t-1')
    click('paste', fail=True)
    assert page.input_value('#nxT1') == 'A-101'
    page.fill('#nxPaste', 'A-101\t600\t1\t08:16\nB-102\t800\t1\t08:40\t80\nC-103\t400\t2\t09:00')
    click('paste')
    click('compare')
    assert '6,390.25 円' in page.inner_text('.ncLedger')
    page.set_viewport_size(dict(width=390, height=900))
    assert page.evaluate('document.documentElement.scrollWidth') <= 390
    click('pick', '0')
    page.set_viewport_size(dict(width=1366, height=920))
    page.select_option('#nxCompareMode', 'length')
    click('compare')
    assert '96.92%' in page.inner_text('#nxOutput')
    assert not page.locator('.ncLedger').count()
    page.select_option('#nxCompareMode', 'yen')
    click('compare')
    click('apply')
    page.reload()
    assert page.input_value('#swSeed') == 'cutcost'
    assert '6,390.25 円' in page.inner_text('.ncHistory')
    page.fill('#nxId', 'COST2')
    page.fill('#nxT1', 'NEW')
    page.fill('#nxL1', '400')
    page.select_option('#nxCompareMode', 'yen')
    page.fill('#nxPenalty1', '275')
    page.fill('#nxPrice', '20')
    click('reuse-cost', 'COST1')
    assert page.input_value('#nxId') == 'COST2' and page.input_value('#nxT1') == 'NEW'
    assert page.input_value('#nxPenalty1') == '275'
    assert page.input_value('#nxCompareMode') == 'yen' and page.input_value('#nxPrice') == '2500'
    assert page.locator('#nxOther select').input_value() == '8'
    click('compare')
    assert page.locator('.ncLedger').count() == 2
    for key in ['COST1-01', 'COST1-02']:
        page.locator('[data-op="work"][data-id="' + key + '"]').first.click()
        page.locator('[data-op="start"]').first.click()
        assert not page.locator('.swAlert').count(), page.inner_text('#swMessage')
        page.locator('[data-op=tab][data-id=cutting]').first.click()
    assert '更新 3' in page.inner_text('#swTools')
    assert not page.locator('[data-op="nest-cancel"]').count()
    assert not errors, errors
    print('Parallel plan, cost breakdown, delivery limit, Excel, errors, narrow display, registration, reload and two starts OK')


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv("APS_CHROMIUM"))
        check(browser.new_page(viewport=dict(width=1440, height=1120), locale="ja-JP"))
        browser.close()
