"""Offline UI acceptance with real controls. Use a fresh Chromium context per width."""
from pathlib import Path
import os
import sys

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
HTML = Path(sys.argv[1]).resolve() if len(sys.argv)>1 else ROOT / 'dist' / 'board.html'


def test(page, width):
    errors, external = [], []
    page.on('pageerror', lambda err: errors.append(str(err)))
    page.on('request', lambda r: external.append(r.url) if r.url.startswith('http') else None)
    page.on('dialog', lambda d: d.accept())
    page.set_default_timeout(25000)

    def click(op, key=''):
        where = '[data-op="'+op+'"]' + ('[data-id="'+key+'"]' if key else '')
        page.locator('#workshop '+where).first.click()

    def journal():
        return page.evaluate("JSON.parse(localStorage.getItem('OpenFactoryAPS.v25.lifecycle')||'[]')")

    def inspect(name):
        assert page.evaluate('document.documentElement.scrollWidth<=innerWidth'), name
        if width == 1480 and (out := os.getenv('APS_SHOTS')):
            page.evaluate('scrollTo(0,0)')
            page.mouse.move(0, 0)
            page.evaluate("document.fonts.ready")
            page.screenshot(path=str(Path(out)/(name+'.png')))

    page.goto(HTML.as_uri())
    page.select_option('#swSeed', 'lifecycle')
    assert page.locator('#ecDecision').count(), (page.inner_text('#workshop')[:500],errors)
    inspect('master-approval')
    click('ec-tab', 'dates')
    page.fill('#ecDate','2027-01-01')
    click('ec-find')
    assert 'ありません' in page.inner_text('#ecFound')
    click('ec-tab', 'requests')
    page.fill('#ecDecision','図面と資材を照合')
    click('ec-approve')
    assert len(journal())==1,(errors,page.inner_text('#swMessage'))
    click('ec-tab','tree')
    page.select_option('#ecBom','HAR/2')
    report=page.inner_text('.ecPair')
    assert '端末線' in report and '防水栓' in report and '不足 2 品目' in report,report
    assert page.locator('tbody tr').filter(has_text='圧着端子').locator('td').all_inner_texts()[1:]==['+10','40','35','5']
    inspect('master-tree')
    click('ec-tab','dates')
    for date,rev in [('2026-12-31',1),('2027-01-01',2)]:
        page.fill('#ecDate',date)
        click('ec-find')
        assert f'HAR 第{rev}版' in page.inner_text('#ecFound')
    click('ec-order')
    assert page.input_value('#catUse')=='HAR:2' and page.input_value('#catDate')=='2027-01-01'
    page.fill('#catId','NEW')
    page.fill('#catTicket','TEST')
    for el in page.locator('#catLots select').all():
        el.select_option(index=1)
    click('cat-checkOrder')
    assert page.locator('#catPreview button').count(),(errors,page.inner_text('#swMessage'))
    page.locator('#catPreview button.primary').first.click()
    assert journal()[-1]['command']['batch']['orders'][0]['context']['date']=='2027-01-01'
    page.reload()
    click('tab','orders')
    assert '2027-01-01' in page.inner_text('#swContent')
    page.select_option('#swSeed','blank')
    click('tab','engineering')
    click('ec-tab','bulk')
    page.set_input_files('#ecFile',str(ROOT/'examples/master-start.xlsx'))
    page.wait_for_function("document.querySelector('#ecJson').value.length>50 || !document.querySelector('#swMessage').hidden")
    assert page.input_value('#ecJson'),page.inner_text('#swMessage')
    page.fill('#ecId','FIRST')
    page.fill('#ecReason','試作')
    click('ec-check')
    assert page.locator('[data-op=ec-draft]').count(),(page.inner_text('#swMessage'),errors)
    page.fill('#ecReason','量産試作')
    assert not page.locator('[data-op=ec-draft]').count()
    click('ec-check')
    inspect('master-bulk')
    click('ec-draft')
    click('ec-submit')
    page.fill('#ecDecision','確認済み')
    click('ec-approve')
    click('ec-tab','tree')
    assert '端末線' in page.inner_text('.ecPair')
    click('ec-tab','bulk')
    page.set_input_files('#ecFile',str(ROOT/'examples/master-change.json'))
    page.wait_for_function("document.querySelector('#ecJson').value.includes('SEAL')")
    page.fill('#ecId','SECOND')
    page.fill('#ecReason','量産試作')
    click('ec-check')
    click('ec-draft')
    click('ec-submit')
    page.fill('#ecDecision','再確認')
    click('ec-return')
    assert '差し戻し' in page.inner_text('#swContent')
    assert not errors and not external,(errors,external)
    print(f'{width}px approvals, dated order, 3-level BOM, XLSX and JSON draft, stale preview, return and reload OK')


with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=os.getenv('APS_CHROMIUM'),headless=True)
    for width,height in [(1480,1080),(390,850)]:
        page=browser.new_page(viewport=dict(width=width,height=height),locale='ja-JP')
        test(page,width)
        page.close()
    browser.close()
