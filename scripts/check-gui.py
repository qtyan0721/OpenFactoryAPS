"""GUI stages 1–2. Run against the packaged HTML in fresh Chromium profiles."""
import os
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

HTML = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path(__file__).resolve().parents[1] / 'dist/board.html'
URL = HTML.as_uri()
ISSUE = '[data-op=issue]'
DIALOG = '#guiIssue'
OK = '#guiIssue button[value=issue]'
BACK = '#guiIssue button[value=cancel]'
PREF = 'OpenFactoryAPS.board.density'


def journal(page):
    return page.evaluate("""() => JSON.parse(localStorage.getItem(
        'OpenFactoryAPS.v24.'+document.querySelector('#swSeed').value)||'[]')""")


def snapshot(page):
    # The reference comes from the unfiltered engine, independently of the board and dialog.
    return page.evaluate("""() => JSON.parse(JSON.stringify(EngineBridge.dispatch({schema:'aps.workshop.v1',method:'base',
        seed:document.querySelector('#swSeed').value,events:[]}).schedule
        .filter(r=>r.status==='pending').map(({id,a,b,lane,family,setup,worker,tool,team})=>
            [id,a,b,{lane,family,setup,worker,tool,team}])))""")


def opened(page):
    page.click(ISSUE)
    page.wait_for_selector(DIALOG+'[open]')
    assert page.locator(BACK).evaluate('x=>x===document.activeElement')
    assert page.locator('#workshop').evaluate('x=>x.inert')


def close(page, how):
    if how in ['Escape', 'Enter']:
        page.keyboard.press(how)
    else:
        page.click(how)
    page.wait_for_selector(DIALOG, state='detached')
    page.wait_for_function("!document.querySelector('#workshop').inert")
    if how != OK:
        assert page.locator(ISSUE).evaluate('x=>x===document.activeElement')


def check_scope(page):
    page.goto(URL)
    page.select_option('#swSeed', 'workforce')
    expected = snapshot(page)
    assert len(expected) == 14
    assert '25 分遅れ' in page.inner_text('.plCustomer')
    assert '顧客納期 09:10' in page.inner_text('.guiDue') and '納入見込 09:35' in page.inner_text('.guiDue')
    assert page.locator('.plDetails dt').filter(has_text='完了差（基準比）').locator('+ dd').inner_text() == '0 分'
    assert page.locator('#plScroll .swBar[data-id=E1]').count() == 2
    page.click('[data-op=pl-switch][data-id=split]')
    page.wait_for_selector('#plSecond')
    for term, count, how in [('ZZZ', 0, 'Escape'), ('E101', 2, 'Enter'), ('E1', 4, BACK), ('', 14, BACK)]:
        page.fill('#plSearch', term)
        opened(page)
        assert page.inner_text(OK) == '全14件を確定'
        assert page.locator('#guiIssue details').evaluate('el=>el.open') == (count < 14)
        rows = page.locator('#guiIssue tbody tr')
        assert rows.count() == 14
        assert rows.locator('td:first-child').all_text_contents() == ['不一致']*(14-count)+['一致']*count
        if count < 14:
            assert f'条件に合わない {14-count}件も確定' in page.inner_text('#guiCounts')
        close(page, how)
        assert page.input_value('#plSearch') == term and not journal(page)
    page.click('[data-op=pl-filter][data-id=late]')
    visible = int(page.inner_text('.plFiltered').split('/')[0])
    opened(page)
    assert 0 < visible < 14
    assert page.locator('#guiIssue td:first-child', has_text='不一致').count() == 14-visible
    close(page, BACK)
    page.click('[data-op=pl-clear]')
    page.fill('#plSearch', 'ZZZ')
    opened(page)
    close(page, OK)
    records = journal(page)
    assert len(records) == 1 and records[0]['command']['snapshot']['slots'] == expected
    assert '全14件' in page.inner_text('#swMessage')
    page.reload()
    assert journal(page) == records and '第 3 版' in page.inner_text('.plTop')
    print('14 pending, 0/2/4/14 matches, late filter, split panes, cancel, exact snapshot and reload')


def check_trial(page):
    page.goto(URL)
    expected = snapshot(page)
    page.click('[data-op=pl-solve]')
    page.wait_for_selector('[data-op=pl-apply]')
    page.select_option('#guiDensity', 'large')
    opened(page)
    assert '試算は破棄' in page.inner_text('#guiNotice')
    close(page, BACK)
    assert page.locator('[data-op=pl-apply]').is_visible() and not journal(page)
    opened(page)
    close(page, OK)
    actual = journal(page)[0]['command']['snapshot']['slots']
    assert actual == expected, (actual[:1], expected[:1], len(actual), len(expected))
    assert not page.locator('[data-op=pl-apply]').count()
    page.select_option('#swSeed', 'demo')
    expected = snapshot(page)
    assert 0 < len(expected) < page.locator('#plPane tbody tr').count()
    opened(page)
    assert sorted(page.locator('#guiIssue tbody th').all_text_contents()) == sorted(r[0] for r in expected)
    close(page, OK)
    actual = journal(page)[0]['command']['snapshot']['slots']
    assert actual == expected, (actual[:1], expected[:1], len(actual), len(expected))
    page.select_option('#swSeed', 'blank')
    assert page.is_disabled(ISSUE)
    print('trial warning, cancellation, applied schedule only, started/completed excluded, empty disabled')


def check_sizes(page):
    page.goto(URL)
    page.select_option('#swSeed', 'workforce')
    page.fill('#plFloor', '08:43')
    page.check('#plUrgent')
    original = page.eval_on_selector_all('#plScroll .swBar', 'bars=>bars.map(b=>[b.dataset.id,b.style.left,b.style.width,b.offsetHeight])')
    assert original
    for size, text, target in [('compact', 12, 29), ('standard', 14, 34), ('large', 16, 42)]:
        page.select_option('#guiDensity', size)
        assert page.input_value('#plFloor') == '08:43' and page.is_checked('#plUrgent')
        assert page.eval_on_selector_all('#plScroll .swBar', 'bars=>bars.map(b=>[b.dataset.id,b.style.left,b.style.width,b.offsetHeight])') == original
        for width, height in [(1920,1080), (1366,768), (1093,614), (390,844), (320,640)]:
            page.set_viewport_size({'width':width, 'height':height})
            measure = page.evaluate("""() => {
                const btn=document.querySelector('[data-op=issue]');
                const axis=document.querySelector('.swAxis .swMachine');
                return [document.documentElement.scrollWidth,axis.scrollWidth-axis.clientWidth,
                    parseFloat(getComputedStyle(btn).fontSize),btn.offsetHeight];
            }""")
            assert measure[0] <= width and measure[1] <= 1, (width, size, measure)
            assert measure[2] == text and measure[3] >= target, (width, size, measure)
            opened(page)
            for button in (OK, BACK):
                box = page.locator(button).bounding_box()
                assert box['x'] >= 0 and box['x']+box['width'] <= width
                assert box['y'] >= 0 and box['y']+box['height'] <= height
            close(page, 'Escape')
        assert not journal(page)
    page.reload()
    assert page.input_value('#guiDensity') == 'large'
    page.evaluate('k=>localStorage.setItem(k,"invalid")', PREF)
    page.reload()
    assert page.input_value('#guiDensity') == 'standard'
    page.evaluate("""key=>{const put=Storage.prototype.setItem;
        Storage.prototype.setItem=function(k,v){if(k===key)throw Error('blocked');return put.call(this,k,v);};}""", PREF)
    page.select_option('#guiDensity', 'compact')
    assert page.get_attribute('#workshop', 'data-density') == 'compact'
    assert '保存できません' in page.inner_text('#guiScaleStatus') and not journal(page)
    print('3 sizes × 5 viewports, chart geometry, drafts, keyboard, storage restoration and failure')


def check_concurrent(page):
    page.goto(URL)
    page.select_option('#swSeed', 'workforce')
    opened(page)
    other = page.context.new_page()
    other.goto(URL)
    other.select_option('#swSeed', 'workforce')
    opened(other)
    close(other, OK)
    saved = journal(other)
    assert len(saved) == 1
    close(page, OK)
    assert '別画面の更新' in page.inner_text('#swMessage')
    assert journal(page) == saved
    print('a stale confirmation cannot overwrite a later local revision')


def check_roles(page):
    # Intercept all requests. No running service, tokens or company data required.
    html = HTML.read_bytes()
    response, requests = {}, []

    def serve(route):
        request = route.request
        requests.append(request.method)
        if request.url == 'http://localhost/gui':
            route.fulfill(body=html, content_type='text/html; charset=utf-8')
        elif request.method == 'GET' and '/api/v1/workshops/' in request.url:
            route.fulfill(json=response)
        elif request.method == 'POST':
            route.fulfill(status=409, json={'detail':'他の担当者が更新しました。'})
        else:
            route.abort()

    page.route('**/*', serve)
    page.goto('http://localhost/gui')
    response.update(page.evaluate("""() => EngineBridge.dispatch({schema:'aps.workshop.v1',
        method:'base',seed:'dispatch',events:[]})"""), actor='test', journal=[])
    for role in ('viewer', 'operator', 'planner', 'publisher'):
        response['role'] = role
        if page.is_hidden('#swPassword'):
            page.click('[data-op=settings]')
        page.fill('#swPassword', 'synthetic')
        page.click('[data-op=login]')
        page.wait_for_selector('[data-op=logout]', state='attached')
        if role == 'publisher':
            assert page.is_enabled(ISSUE)
            opened(page)
            close(page, BACK)
            assert 'POST' not in requests
            opened(page)
            close(page, OK)
            assert '他の担当者が更新' in page.inner_text('#swMessage')
            assert requests.count('POST') == 1 and not journal(page)
        else:
            assert page.is_disabled(ISSUE) and 'POST' not in requests
            page.click('[data-op=settings]')
            page.click('[data-op=logout]')
    print('mock shared service, four roles, cancel sends nothing, 409 is shown without a local write')


def main():
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv('APS_CHROMIUM'))
        print('Chromium', browser.version)
        for check in [check_scope, check_trial, check_sizes, check_concurrent, check_roles]:
            context = browser.new_context(locale='ja-JP', viewport={'width':1366, 'height':768})
            page = context.new_page()
            page.set_default_timeout(30000)
            errors = []
            page.on('pageerror', lambda error: errors.append(str(error)))
            if check != check_roles:
                page.on('request', lambda r: errors.append(r.url) if r.url.startswith('http') else None)
            check(page)
            assert not errors, errors
            context.close()
        browser.close()


if __name__ == '__main__':
    main()
