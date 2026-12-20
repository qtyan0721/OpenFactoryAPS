"""Exercise real mouse + keyboard handling against a standalone release HTML."""
import os
import sys
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
HTML = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else ROOT / "dist" / "board.html"
JOB = 'H104-1-A'


def check(page, width):
    page.set_default_timeout(16000)
    errors, requests, dialogs = [], [], []
    accept = False
    page.on('pageerror', lambda err: errors.append(str(err)))
    page.on('request', lambda r: requests.append(r.url) if r.url.startswith('http') else None)

    def respond(d):
        dialogs.append(d.message)
        d.accept() if accept else d.dismiss()

    def click(op, key='', parent='#workshop'):
        selector = f'[data-op="{op}"]' + (f'[data-id="{key}"]' if key else '')
        page.locator(parent+' '+selector).first.click()

    def shot(name, top=True):
        if width == 1440 and (out := os.getenv('APS_SHOTS')):
            if top:
                page.evaluate("scrollTo(0,0)")
            page.mouse.move(1, 1)
            page.evaluate('document.fonts.ready')
            page.screenshot(path=str(Path(out) / (name+'.png')))

    def fits():
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth"), width

    def log():
        return page.evaluate("JSON.parse(localStorage.getItem('OpenFactoryAPS.v25.staff')||'[]')")

    def bar(job=JOB, pane='plScroll'):
        return page.locator(f'#{pane} .swBar[data-id="{job}"]')

    def drag(worker, cancel=False):
        page.evaluate("document.getElementById('plScroll').scrollIntoView({block:'center'})")
        box = bar().bounding_box()
        dest = page.locator(f'#plScroll .swTrack[data-worker="{worker}"]').bounding_box()
        x, y = box['x']+box['width']*.5, box['y']+box['height']*.5
        page.mouse.move(x, y)
        page.mouse.down()
        page.mouse.move(x, dest['y']+dest['height']*.5, steps=8)
        assert ('移動不可' if worker == 'P03' else worker) in page.inner_text('#gtDragNote')
        if cancel:
            page.keyboard.press('Escape')
        page.mouse.up()
        page.wait_for_timeout(160)

    page.on('dialog', respond)
    page.goto(HTML.as_uri())
    page.select_option('#swSeed', 'staff')
    assert page.get_attribute('#plScroll', 'data-mode') == 'person'
    assert page.locator('#plScroll .swBar').count() == 35
    assert page.locator('.swTrack[data-worker]').count() == 6
    assert '担当記録なし 5件' in page.inner_text('.gtUnassigned summary')
    assert page.locator('[data-op=pl-undo]').is_disabled()
    assert set(page.locator('#plAssignee option').evaluate_all('els=>els.map(e=>e.value)')) == {'','P01','P02'}
    click('pl-pane', 'people')
    assert '615 分' in page.inner_text('#plPane') and '195 分' in page.inner_text('#plPane')
    page.select_option('#plStaffDay', '0')
    assert '120 分' in page.locator('.gtFree summary').first.inner_text()
    page.locator('.gtFree summary').first.click()
    assert '09:15' not in page.locator('.gtFree').first.inner_text()
    shot('staff23')
    page.select_option('#plStaffDay', '-1')
    fits()
    click('pl-switch', 'wait')
    assert '65 分' in page.inner_text('.gtGapInfo') and '20 分' in page.inner_text('.gtGapInfo')
    click('pl-switch', 'split')
    assert page.get_attribute('#plSecond', 'data-mode') == 'machine'
    assert page.locator('#plSecond .swBar').count() == 40
    assert page.locator('#gtPanes .swBar.chosen').count() == 2
    shot('dual23')
    fits()
    page.locator('#gtGrip').press('ArrowDown')
    assert page.get_attribute('#gtGrip', 'aria-valuenow') == '55'
    click('pl-zoom', 'in')
    page.eval_on_selector('#plScroll', 'el=>el.scrollLeft=135')
    page.wait_for_function("Math.abs(document.querySelector('#plSecond').scrollLeft-135)<2")
    click('pl-zoom', 'fit')
    page.select_option('#plOther', 'order')
    assert page.locator('#plSecond .plRows .swMachine').count() == 8
    click('pl-switch', 'split')
    click('pl-pane', 'waits')
    assert page.locator('#plPane tbody tr').count() == 32
    if width == 1440:
        drag('P03')
        assert not dialogs and not log() and '資格' in page.inner_text('#swMessage')
        drag('P01', cancel=True)
        assert not dialogs and not log()
        drag('P01')
        assert not log() and '担当 P01' in dialogs[-1]
        accept = True
        drag('P01')
        assert page.input_value('#plAssignee') == 'P01'
        assert page.locator('.swTrack[data-worker="P01"] .swBar[data-id="'+JOB+'"]').count() == 1
        page.reload()
        assert page.input_value('#plAssignee') == 'P01'
        page.keyboard.press('Control+z')
        assert log()[-1]['command'] == dict(type='undo_plan', target=1)
        assert page.input_value('#plAssignee') == ''
        page.keyboard.press('Control+y')
        assert page.input_value('#plAssignee') == 'P01'
        click('pl-undo')
        assert len(log()) == 4
        bar().click(modifiers=['Control'])
        bar('H105-1-P').click(modifiers=['Control'])
        assert '2 作業選択' in page.inner_text('#gtBatch')
        page.keyboard.press('Escape')
        bar('H105-1-A').click()
        bar('H107-1-A').click(modifiers=['Shift'])
        assert '3 作業選択' in page.inner_text('#gtBatch')
        click('pl-clearMarks')
        bar().press('Shift+F10')
        page.keyboard.press('End')
        page.keyboard.press('Escape')
        assert not page.locator('#gtMenu').count()
        bar().click(button='right')
    else:
        click('pl-menu')
    fits()
    click('pl-orderMark', JOB, '#gtMenu')
    assert '5 作業選択' in page.inner_text('#gtBatch')
    count = len(log())
    page.fill('#gtMinutes', '0')
    click('pl-shift', '1')
    assert len(log()) == count and '正の整数' in page.inner_text('#swMessage')
    page.fill('#gtMinutes', '30')
    click('pl-shift', '1')
    assert '5 作業を一括移動' in page.inner_text('#plPane') and page.locator('.plProposal').count()
    shot('batch23', False)
    fits()
    accept = False
    click('pl-apply')
    assert len(log()) == count
    accept = True
    click('pl-apply')
    assert len(log()) == count+1
    changes = log()[-1]['command']['rules']['overrides']
    assert len([r for r in changes if r['id'].startswith('H104-') and r['earliest']]) == 5
    assert page.locator('[data-op=pl-redo]').is_disabled()
    click('pl-undo')
    click('pl-redo')
    assert len(log()) == count+3
    click('tab', 'capacity')
    click('cap-group', 'resources')
    page.select_option('#cPerson', 'P02')
    click('cap-add', 'individual')
    assert '重複' in page.inner_text('#swMessage') and len(log()) == count+3
    page.select_option('#cPeriod', 'absences')
    page.fill('#cOpen', '15:50')
    page.fill('#cClose', '16:10')
    click('cap-add', 'individual')
    assert len(log()) == count+3
    click('cap-apply')
    w = next(w for w in log()[-1]['command']['rules']['workers'] if w['id'] == 'P02')
    assert [470, 490] in w['absences']
    assert not errors and not requests, (errors, requests)
    print(f'Gantt {width}px OK with {len(log())} audited events')


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv("APS_CHROMIUM"), headless=True)
        for width, height in [(1440, 1120), (390, 850)]:
            page = browser.new_page(viewport=dict(width=width, height=height), locale='ja-JP')
            check(page, width)
            page.close()
        browser.close()
