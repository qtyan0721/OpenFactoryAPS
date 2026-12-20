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
        return page.evaluate("JSON.parse(localStorage.getItem('OpenFactoryAPS.v24.workforce')||'[]')")

    def inspect(name):
        assert page.evaluate('document.documentElement.scrollWidth<=innerWidth'), name
        if width == 1480 and (out := os.getenv('APS_SHOTS')):
            page.evaluate('scrollTo(0,0)')
            page.mouse.move(0, 0)
            page.evaluate("document.fonts.ready")
            page.screenshot(path=str(Path(out)/(name+'.png')))

    page.goto(HTML.as_uri())
    page.select_option('#swSeed', 'workforce')
    assert page.locator('#plScroll .wfMonitor').count() == 2
    assert '12,995' in page.inner_text('.wfSummary')
    assert page.eval_on_selector('.wfSummary','el=>el.scrollHeight<=el.clientHeight+1')
    assert '無人' in page.inner_text('.wfDetail')
    assert page.locator('#plScroll .swBar[data-id=E1]').count()==2
    click('pl-pane', 'people')
    assert '30 分' in page.locator('#plPane tr').filter(has_text="P03").first.inner_text()
    inspect('workforce24')
    click('pl-mode', 'machine')
    assert page.locator('#plScroll .swBar[data-id=E1]').count()==1
    assert page.locator('#plScroll .swBar[data-id=E1] .wfUnload').count()==1
    click('pl-mode', 'person')
    click('labor', 'skills')
    inspect('matrix24')
    page.select_option('#cWfWorker','P03')
    page.fill('#cWfLimit','9')
    click('cap-wf-profile')
    assert '同時監視' in page.inner_text('#swMessage') and not journal()
    page.fill('#cWfLimit','1')
    click('cap-wf-profile')
    assert page.locator('.capPreview').count() and not journal()
    click('cap-discard')
    click('cap-wf-panel','crew')
    click('cap-wf-process','EPI')
    assert page.input_value('#cWfNum1')=='0'
    inspect('crew24')
    page.fill('#cWfNum1','2')
    page.check('#cWfMonitor')
    click('cap-wf-crew')
    assert '多台監視' in page.inner_text('#swMessage')
    page.uncheck('#cWfMonitor')
    page.fill('#cWfNum1','0')
    page.fill('#cWfTime2','8')
    click('cap-wf-crew')
    assert page.locator('.capPreview').count()
    click('cap-discard')
    click('cap-wf-panel','shifts')
    page.select_option('#cWfLeft','P01')
    page.select_option('#cWfRight','P04')
    click('cap-wf-swap')
    assert 'P01 ⇄ P04' in page.inner_text('#swContent')
    click('cap-wf-accept')
    assert page.locator('.capPreview').count() and not journal()
    click('cap-discard')
    click('cap-wf-search')
    alternatives=page.locator('[data-op=cap-wf-accept]')
    alternatives.first.wait_for(timeout=45000)
    assert alternatives.count()==3 and not journal()
    assert page.locator('dialog[open]').count()==0
    amounts=alternatives.evaluate_all('''els=>els.map(b=>Number(b.closest('tr').cells[8].querySelector('b').textContent.replace(/[^0-9]/g,'')))''')
    assert amounts==sorted(amounts)
    click('cap-wf-accept','1')
    assert page.locator('.capPreview').count() and not journal()
    click('cap-discard')
    page.select_option('#cWfWorker','P01')
    page.select_option('#cWfDay','1')
    page.select_option('#cWfType','off')
    click('cap-wf-shift')
    assert '休み' in page.inner_text('#swContent') and not journal()
    click('cap-discard')
    click('cap-wf-panel','cost')
    click('cap-wf-compare')
    assert page.locator('[data-op=cap-wf-pick]').count()==4
    assert '41,124' in page.inner_text('#swContent') and '327,046' in page.inner_text('#swContent')
    inspect('comparison24')
    click('cap-wf-pick','0')
    assert not journal()
    click('cap-apply')
    assert len(journal())==1 and not journal()[0]['command']['rules']['labor']['overtime']
    click('tab','board')
    assert '327,046' in page.inner_text('.wfSummary')
    click('pl-undo')
    assert '41,124' in page.inner_text('.wfSummary')
    click('issue')
    page.locator('#guiIssue button[value="issue"]').click()
    page.locator('#guiIssue').wait_for(state='detached')
    snap=journal()[-1]['command']['snapshot']
    assert next(a for a in snap['slots'] if a[0]=='E1')[3]['team']['duration']==75
    click('work','E1')
    click('start')
    assert journal()[-1]['command']['assigned']['team']['duties'][1]['a']==70
    page.reload()
    click('pl-mode','person')
    assert '着手中' in page.locator('.swBar[data-id=E1]').first.get_attribute('title')
    assert not errors and not external,(errors,external)
    print(f'{width}px verified staffing, handover, shift comparison, edit, undo, issue, actual, refresh')


with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=os.getenv('APS_CHROMIUM'),headless=True)
    for width,height in [(1480,1080),(390,850)]:
        page=browser.new_page(viewport=dict(width=width,height=height),locale='ja-JP')
        test(page,width)
        page.close()
    browser.close()
