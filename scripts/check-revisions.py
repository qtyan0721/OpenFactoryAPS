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
        return page.evaluate("JSON.parse(localStorage.getItem('OpenFactoryAPS.v25.revisions')||'[]')")

    def inspect(name):
        assert page.evaluate('document.documentElement.scrollWidth<=innerWidth'), name
        if width == 1480 and (out := os.getenv('APS_SHOTS')):
            page.evaluate('scrollTo(0,0)')
            page.mouse.move(0, 0)
            page.evaluate("document.fonts.ready")
            page.screenshot(path=str(Path(out)/(name+'.png')))

    page.goto(HTML.as_uri())
    page.select_option('#swSeed', 'revisions')
    click('tab','routes')
    assert page.input_value('#catRevision')=='2'
    page.fill('#catBomSets','10')
    report=page.inner_text('#catReport')
    assert '圧着端子　20個' in report and '圧着端子　30個' in report and '防水栓　10個' in report,report
    assert 'ハーネス組立品' not in report and not journal()
    inspect('revisions-bom')
    page.locator('#catReport summary').click()
    assert '仕掛品' in page.inner_text('#catReport')
    page.select_option('#catWhere','防水栓')
    assert 'NEW' in page.inner_text('#catUsed') and 'OLD' not in page.inner_text('#catUsed')
    page.select_option('#catWhere','ハーネス組立品')
    assert '未着手・予約' in page.inner_text('#catUsed')
    click('cat-showRoute','HAR/1')
    assert page.input_value('#catRevision')=='1'
    page.select_option('#catCompare','2')
    assert '削除' in page.inner_text('.revDelta')
    click('tab','master')
    click('master','FIT')
    assert 'J2' in page.inner_text('.masterInfo')
    page.select_option('#swVersion','1')
    assert 'J1' in page.inner_text('.masterInfo') and 'J2' not in page.inner_text('.masterInfo')
    click('master-route','HAR/1')
    assert page.input_value('#catRevision')=='1'
    click('tab','master')
    click('master-resources','FIT/2')
    assert page.input_value('#cRevision')=='2' and page.input_value('#cSkill')=='S2'
    assert page.is_checked('#cAlt7')
    page.select_option('#cRevision','1')
    assert page.input_value('#cSkill')=='S' and not page.is_checked('#cAlt7')
    page.select_option('#cRevision','2')
    page.fill('#cTool','J3')
    click('cap-add','processes')
    impact=page.inner_text('.revImpact')
    assert 'NEW-1-A' in impact and 'OLD-1-A' not in impact and not journal(),impact
    inspect('revisions-impact')
    click('cap-apply')
    assert len(journal())==1
    click('tab','orders')
    assert page.is_checked('#catLock')
    assert '固定' in page.inner_text('#swContent')
    page.locator('.revIssued summary').first.click()
    assert '変更あり' in page.inner_text('.revIssued[open]')
    click('tab','capacity')
    click('cap-group','labor')
    click('cap-wf-panel','crew')
    page.select_option('#cWfProcess','FIT')
    page.select_option('#cWfRevision','2')
    page.fill('#cWfMin1','24')
    click('cap-wf-crew')
    assert not page.locator('.capPreview').count()
    page.fill('#cWfMin1','100')
    page.check('#cWfFixed')
    click('cap-wf-crew')
    assert 'NEW-1-A' in page.inner_text('.revImpact')
    click('cap-apply')
    rows=journal()[-1]['command']['rules']['processes']
    exact=next(p for p in rows if p.get('revision')==2)
    assert exact['tool']=='J3' and exact['crew']['fixed_time'] and exact['crew']['min_efficiency']==[0,100,0]
    click('tab','master')
    click('master','FIT')
    assert page.is_checked('#swCopyConditions')
    click('saveMaster')
    assert page.input_value('#swVersion')=='3' and 'J3' in page.inner_text('.masterInfo')
    assert journal()[-1]['command']['copy_conditions_from']==2
    page.reload()
    click('tab','master')
    click('master','FIT')
    assert 'J3' in page.inner_text('.masterInfo')
    inspect('revisions-master')
    click('tab','routes')
    assert 'FIT v2' in page.inner_text('#swContent') and 'FIT v3' not in page.inner_text('#swContent')
    click('cat-editRoute')
    page.locator('select[id^="catRev"]').first.select_option('3')
    click('cat-checkRoute')
    assert 'FIT v3' in page.inner_text('#catPreview') and '構成の変更点' in page.inner_text('#catPreview')
    assert len(journal())==3 and not errors and not external,(errors,external)
    click('tab','orders')
    page.fill('#catId','TRIAL')
    page.fill('#catTicket','T100')
    page.select_option('#catUse','HAR:1')
    page.select_option('#catLot0','T01')
    page.select_option('#catLot1','W01')
    click('cat-checkOrder')
    assert '固定' in page.inner_text('#catPreview') and 'J1' in page.inner_text('#catPreview')
    click('cat-commit')
    assert journal()[-1]['command']['batch']['orders'][0]['lock_conditions']
    page.reload()
    click('tab','capacity')
    click('cap-group','resources')
    page.select_option('#cProcess','FIT')
    page.select_option('#cRevision','0')
    page.fill('#cSkill','QA')
    click('cap-add','processes')
    assert 'TRIAL-1-A' in page.inner_text('.revImpact') and 'OLD-1-A' in page.inner_text('.revImpact')
    assert '変更 0 件' in page.inner_text('.capPreview')
    click('cap-discard')
    assert len(journal())==4
    page.fill('#cSkill','QA')
    click('cap-add','processes')
    click('cap-apply')
    assert len(journal())==5
    click('tab','board')
    click('pl-undo')
    assert journal()[-1]['command']==dict(type='undo_plan',target=5)
    click('pl-redo')
    assert journal()[-1]['command']==dict(type='redo_plan',target=5)
    page.reload()
    click('tab','orders')
    frozen=page.locator('tr').filter(has_text='TRIAL').first
    frozen.locator('.revIssued summary').click()
    assert '変更あり' in frozen.inner_text() and '固定' in frozen.inner_text()
    assert len(journal())==7 and not errors and not external,(errors,external)
    print(f'{width}px verified BOM, where-used, impact, crew, snapshot, master copy, preview and reload')


with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=os.getenv('APS_CHROMIUM'),headless=True)
    for width,height in [(1480,1080),(390,850)]:
        page=browser.new_page(viewport=dict(width=width,height=height),locale='ja-JP')
        test(page,width)
        page.close()
    browser.close()
