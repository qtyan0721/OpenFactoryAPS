"""Exercise the planning board with real pointer events and an offline browser."""
from pathlib import Path
import os
import sys
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
HTML = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else ROOT / "dist" / "board.html"


def check(page, width):
    page.set_default_timeout(20000)
    errors, requests, dialogs = [], [], []
    accept = False
    page.on('pageerror', lambda x: errors.append(str(x)))
    page.on('request', lambda r: requests.append(r.url) if r.url.startswith('http') else None)

    def on_dialog(d):
        dialogs.append(d.message)
        d.accept() if accept else d.dismiss()

    page.on('dialog', on_dialog)

    def click(op, key=''):
        selector = f'[data-op="{op}"]' + (f'[data-id="{key}"]' if key else '')
        page.locator('#workshop '+selector).first.click()

    def snapshot(name):
        if width == 1440 and (out := os.getenv('APS_SHOTS')):
            page.mouse.move(1, 1)
            page.evaluate('document.fonts.ready')
            page.screenshot(path=str(Path(out) / (name+'.png')))

    def fits():
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth"), width

    def log():
        return page.evaluate("JSON.parse(localStorage.getItem('OpenFactoryAPS.v24.dispatch')||'[]')")

    def drag(job, target):
        page.evaluate("document.getElementById('plScroll').scrollIntoView({block:'center'})")
        bar = page.locator('.swBar[data-id="'+job+'"]').bounding_box()
        dest = page.locator('.swTrack[data-lane="'+str(target)+'"]').bounding_box()
        x, y = bar['x']+bar['width']*.5, bar['y']+bar['height']*.5
        page.mouse.move(x, y)
        page.mouse.down()
        page.mouse.move(x, dest['y']+dest['height']*.5, steps=10)
        page.mouse.up()
        page.wait_for_timeout(180)

    page.goto(HTML.as_uri())
    assert page.input_value('#swSeed') == 'dispatch'
    assert page.locator('.swBar').count() == page.locator('.swBaseline').count() == 40
    assert page.locator('.plLinks path[marker-end]').count() == 4
    assert '25 分遅れ' in page.inner_text('.plCustomer')
    assert '80 分' in page.inner_text('.plStats')
    fits()
    snapshot('planning22')
    click('pl-settings')
    click('pl-preset', 'sales')
    assert page.locator('.plRows .swMachine strong').first.inner_text() == 'H105'
    page.select_option('#plLabel', 'start')
    assert '11:10' in page.locator('.swBar.chosen').inner_text()
    page.reload()
    assert '11:10' in page.locator('.swBar.chosen').inner_text()
    click('pl-settings')
    click('pl-preset', 'planning')
    click('pl-settings')
    click('pl-mode', 'order')
    assert page.locator('.plRows .swMachine').count() == 8
    assert page.locator('.swBar.chosen').get_attribute('data-id') == 'H104-1-G'
    fits()
    snapshot('orders22')
    click('pl-mode', 'load')
    assert page.locator('.plRows .plHeat').first.inner_text() == '100%'
    fits()
    snapshot('load22')
    click('pl-switch', 'daily')
    assert page.locator('.plRows .plHeat').count() == 6
    assert '320 / 1415' in page.locator('.plRows .plHeat').first.get_attribute('title')
    click('pl-switch', 'daily')
    click('pl-heat', '0,0,60')
    assert page.locator('#plScroll').evaluate('e=>e.scrollWidth>e.clientWidth')
    click('pl-zoom', 'fit')
    click('pl-switch', 'baseline')
    assert page.locator('.swBaseline').count() == 0
    click('pl-switch', 'baseline')
    page.select_option('#plColor', 'due')
    click('pl-filter', 'late')
    assert page.locator('.swBar').count() == 15
    page.fill('#plSearch', '和光')
    assert page.locator(".swBar").count() == 5
    page.fill('#plSearch', '対象外')
    assert page.locator(".swBar").count() == 0
    click('pl-clear')
    assert page.locator('.swBar').count() == 40
    page.select_option('#plColor', 'order')
    click('focus', 'H104-1-G')
    click('pl-solve')
    page.locator('[data-op=pl-apply]').wait_for()
    assert not log()
    assert 'R-01' in page.inner_text('#plPane') and '14:15' in page.inner_text('#plPane')
    assert page.locator('.plProposal').count() == 25
    fits()
    click('pl-show')
    snapshot('overlay22')
    click('pl-results')
    snapshot('recovery22')
    click('pl-apply')
    assert not log() and '変更後　納期超過 0 件' in dialogs[-1]
    accept = True
    click('pl-apply')
    assert len(log()) == 1 and log()[0]['command']['type'] == 'mrp_rebind'
    assert '余裕 5 分' in page.inner_text('.plCustomer')
    page.reload()
    assert '余裕 5 分' in page.inner_text('.plCustomer')
    click('focus', 'H104-1-A')
    lane = int(page.locator('.swBar.chosen').evaluate("e=>e.closest('.swTrack').dataset.lane"))
    target = 9 if lane == 5 else 5
    page.select_option('#plLane', str(target))
    page.check('#plUrgent')
    click('pl-adjust', 'H104-1-A')
    assert '特急' in page.inner_text('#plPane') and len(log()) == 1
    click('pl-discard')
    assert len(log()) == 1
    if width > 1200:
        drag('H104-1-A', 0)
        assert '使用できない設備' in page.inner_text('#swMessage') and len(log()) == 1
        drag('H104-1-A', target)
        assert '組立台' in dialogs[-1] and '納期超過' in dialogs[-1], dialogs
        assert len(log()) == 2
        edited = next(x for x in log()[-1]['command']['rules']['overrides'] if x['id'] == 'H104-1-A')
        assert edited['lane'] == target and not edited.get('earliest')
        page.reload()
        click('focus', 'H104-1-A')
        assert page.input_value('#plLane') == str(target)
        page.select_option('#plLane', '')
        click('pl-adjust', 'H104-1-A')
        click('pl-apply')
        assert len(log()) == 3 and page.input_value('#plLane') == ''
    fits()
    assert not errors and not requests, (errors, requests)
    print(f'Planning board {width}px OK, {len(log())} saved commands')


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv("APS_CHROMIUM"), headless=True)
        for width, height in [(1440, 950), (390, 850)]:
            page = browser.new_page(viewport=dict(width=width, height=height), locale='ja-JP')
            check(page, width)
            page.close()
        browser.close()
