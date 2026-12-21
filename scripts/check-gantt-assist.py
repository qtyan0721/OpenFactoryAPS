"""Exercise the actual standalone HTML. Use only built-in samples in a fresh profile."""
import os
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

HTML = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path(__file__).resolve().parents[1] / "dist/board.html"


def check(p):
    errors, requests, questions = [], [], []
    commit = False
    p.set_default_timeout(120000)
    p.on('pageerror', lambda e: errors.append(str(e)))
    p.on('request', lambda r: requests.append(r.url) if r.url.startswith(('http:', 'https:')) else None)

    def confirm(d):
        questions.append(d.message)
        d.accept() if commit else d.dismiss()

    p.on('dialog', confirm)
    p.goto(HTML.as_uri())
    p.select_option('#swSeed', 'staff')
    a, i = 'H104-1-A', 'H104-1-I'

    def bar(job):
        return p.locator(f'#plScroll .swBar[data-id="{job}"]').first

    def click(op, name=None):
        selector = f'[data-op="pl-{op}"]'
        if name is not None:
            selector += f'[data-id="{name}"]'
        p.locator(selector).first.click()

    def journal():
        return p.evaluate("JSON.parse(localStorage.getItem('OpenFactoryAPS.v25.staff')||'[]')")

    def size(selector):
        return p.locator(selector).first.bounding_box()

    def ids():
        return p.eval_on_selector_all('#plScroll .gtMarked', '(bs)=>bs.map(b=>b.dataset.id)')

    def drag(box, dx, dy, cancel=False):
        x, y = box['x'] + box['width']/2, box['y'] + box['height']/2
        p.mouse.move(x, y)
        p.mouse.down()
        p.mouse.move(x+dx, y+dy, steps=5)
        if cancel:
            p.keyboard.press('Escape')
        p.mouse.up()

    bar(a).wait_for()
    assert not journal()
    bar(a).click(button='right')
    assert 'H104-1-C' in p.inner_text('#gtMenu') and i in p.inner_text('#gtMenu')
    click('diagnose')
    assert '開始待ち 65分' in p.inner_text('#gaPanel')
    assert bar(a).get_attribute('data-ga-trace') == 'peak'
    assert bar('H103-1-I').get_attribute('data-ga-trace') == 'busy'
    p.click('#gaPanel summary')
    assert 'P02 勤務外・不在 45分' in p.inner_text('#gaPanel')
    p.select_option('#gaOrder', 'H105')
    assert p.input_value('#gaOrder') == 'H105'
    p.click('[data-ga="dismiss"]')
    assert not p.locator('[data-ga-trace]').count()
    print('delay sources, candidate, cross-order evidence, change order, clear', flush=True)

    click('mode', 'machine')
    name, row = '#plScroll .swMachine', '#plScroll .plRows .swLane'
    col = '#plScroll [data-ga-grip=width]'
    height = '#plScroll [data-ga-grip=height]'
    original, standard = size(name)['width'], size(row)['height']
    drag(size(col), 51, 0)
    assert size(name)['width'] == original+51
    drag(size(height), 0, 27)
    assert size(row)['height'] == standard+27
    assert p.locator(row).nth(1).bounding_box()['height'] == standard
    drag(size(height), 0, 15, cancel=True)
    assert size(row)['height'] == standard+27
    click('mode', 'load')
    assert size(row)['height'] == standard+27
    p.locator(height).first.press('ArrowDown')
    assert size(row)['height'] == standard+28
    click('mode', 'machine')
    assert size(row)['height'] == standard+28
    p.locator(height).first.press('Enter')
    assert size(row)['height'] == standard
    click('settings')
    p.locator('[data-ga-size=height]').press('End')
    assert size(row)['height'] == 120
    click('settings')
    p.reload()
    bar(a).wait_for()
    assert size(row)['height'] == 120 and size(name)['width'] == original+51
    click('switch', 'split')
    # With the viewport height fixed, shrinking the first row changes the
    # map, the selection window and its hit testing even though the pane did
    # not resize. At 12.5%, the right edge moves from row 1 to row 2.
    p.click('[data-gx=map]')
    color = """() => {
        const c=document.querySelector('#gxMap canvas');
        return c.getContext('2d').getImageData(c.width-3,Math.floor(c.height/8),1,1).data[0]
    }"""
    assert p.evaluate(color) == 255
    p.locator(height).first.press('Home')
    assert size(row)['height'] == 44
    p.wait_for_function("()=>("+color+")()===242", timeout=10000)
    canvas = p.locator('#gxMap canvas')
    canvas.scroll_into_view_if_needed()
    m = canvas.bounding_box()
    x, y = round(m['x']+m['width']*.5), round(m['y']+m['height']*.5)
    p.mouse.click(x, y)
    actual, wanted, border, sy = p.eval_on_selector('#plScroll', """(pane,ratio)=>{
      const rows=pane.querySelector('.plRows').offsetHeight;
      const h=pane.clientHeight-pane.querySelector('.swAxis').offsetHeight-pane.querySelector('.plTotal').offsetHeight;
      const expected=Math.max(0,Math.min(rows-h,ratio*rows-h/2));
      const tile=document.querySelector('#gxMap i');
      return [pane.scrollTop,expected,parseFloat(tile.style.height),100*h/rows];
    }""", (y-m['y'])/m['height'])
    assert 0 < wanted and abs(actual-wanted) < 1.1, (actual, wanted)
    assert abs(border-sy) < .05, (border, sy)
    p.click('[data-gx=map]')
    p.locator(height).first.press('Enter')
    print("overview reflects variable rows, frame size and click position", flush=True)
    assert size('#plSecond .swMachine')['width'] == size(name)['width']
    click('switch', 'split')
    click('settings')
    p.click('[data-ga=reset]')
    click('settings')
    assert size(row)['height'] == standard and size(name)['width'] == original
    assert not journal()
    print('local size, pointer/keyboard, resize/cancel, reload, split, reset', flush=True)

    click('mode', 'order')
    p.eval_on_selector('#plScroll', "e=>e.scrollIntoView({block:'center'})")
    p.click('[data-ga=box]')
    first, last = bar(a).bounding_box(), bar(i).bounding_box()
    x, y = first['x']-4, first['y']-3
    right, bottom = last['x']+last['width']-3, last['y']+22
    p.mouse.move(x, y)
    p.mouse.down()
    p.mouse.move(right, bottom, steps=4)
    assert '2 作業' in p.inner_text('#gaFrame')
    p.keyboard.press('Escape')
    p.mouse.up()
    assert not ids() and not p.locator('#gaFrame').count()
    first = bar(a).bounding_box()
    y, bottom = first['y']-3, first['y']+22
    p.keyboard.down('Shift')
    p.mouse.move(x, y)
    p.mouse.down()
    p.mouse.move(right, bottom, steps=4)
    p.mouse.up()
    p.keyboard.up('Shift')
    assert ids() == [a, i], ids()
    assert not journal()
    bar(i).press('Shift+F10')
    assert '2作業' in p.inner_text('#gtMenu')
    click('later')
    assert '2 作業の開始下限を変更' in p.inner_text('#plPane')
    click('apply')
    assert not journal() and len(questions) == 1
    click('discard')
    print('box cancel, Shift selection, right-click multi preview, cancel with unchanged journal', flush=True)

    bar(a).scroll_into_view_if_needed()
    drag(bar(a).bounding_box(), 52, 0)
    assert '2 作業を一括移動' in p.inner_text('#plPane')
    assert not journal() and len(questions) == 1
    commit = True
    click('apply')
    assert len(journal()) == 1 and len(questions) == 2
    rules = journal()[0]['command']['rules']['overrides']
    moved = {r['id']: r.get('earliest') for r in rules if r['id'] in (a, i)}
    assert moved[a] - 330 == moved[i] - 410 > 0, moved
    click('undo')
    assert len(journal()) == 2 and journal()[-1]['command']['type'] == 'undo_plan'
    print('single confirmed multi-command with equal offset, undo', moved, flush=True)

    for width in [1366, 1093, 390, 320]:
        p.set_viewport_size({'width': width, 'height': 860})
        p.click('[data-ga=delay]')
        p.click('#gaPanel summary')
        for selector in ['#gaPanel', '.gtActions', '.plChart']:
            assert p.eval_on_selector(selector, 'e=>e.scrollWidth<=e.clientWidth+1'), (width, selector)
        assert p.evaluate('document.documentElement.scrollWidth<=innerWidth+1'), width
        p.click('[data-ga=dismiss]')
    assert not errors and not requests, (errors, requests)
    print('4 widths, no errors and no external requests', flush=True)


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv('APS_CHROMIUM') or None)
        check(browser.new_page(locale='ja-JP', viewport={'width': 1440, 'height': 990}))
        browser.close()
