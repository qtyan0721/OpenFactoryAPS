"""Run the built board in isolated profiles with fictional data and no server."""
import os
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

HTML = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path(__file__).resolve().parents[1] / 'dist/board.html'
KEY = 'OpenFactoryAPS.board.views.v1'


def check(p):
    errors, requests, answers = [], [], []
    p.set_default_timeout(120000)
    p.on('pageerror', lambda e: errors.append(str(e)))
    p.on('request', lambda r: requests.append(r.url) if r.url.startswith(('http:', 'https:')) else None)

    def respond(d):
        action = answers.pop(0) if answers else None
        if action is None:
            errors.append(d.message)
        d.accept(action if isinstance(action, str) else '') if action else d.dismiss()

    p.on('dialog', respond)
    p.goto(HTML.as_uri())
    p.select_option('#swSeed', 'staff')

    def op(n, i=None):
        p.click('[data-pv="'+n+'"]'+('' if i is None else f'[data-i="{i}"]'))

    def open_views():
        p.click('#pvOpen')
        assert p.is_visible('#pvDialog')

    def use(i):
        open_views()
        op('use', i)
        assert not p.locator('#pvDialog').count()

    def state():
        return p.evaluate("k=>JSON.parse(localStorage.getItem(k))", KEY)

    def record():
        return p.evaluate("""()=>Object.entries(localStorage).filter(([k])=>k.startsWith('OpenFactoryAPS.v2')).sort()""")

    def draft():
        return p.evaluate("""()=>[plSearch.value,plFilter.value,plFloor.value,plUrgent.checked,plLane.value,
            plAssignee?.value,gtMinutes.value,gtBatch.querySelector('b').textContent,
            document.querySelector('.plAdjust b').textContent,swMethod.value]""")

    def dimensions():
        return p.evaluate("""()=>[workshop.dataset.density,plScroll.dataset.mode,plColor.value,
            document.querySelector('[data-ga-size=height]').value,document.querySelector('[data-ga-size=width]').value,
            document.querySelector('[data-gx=cross]').getAttribute('aria-pressed'),!!document.querySelector('#gxMap')]""")

    p.wait_for_selector('#plFloor')
    before = record()
    p.fill('#plSearch', 'H104')
    p.click('[data-op=pl-multi]')
    p.click('[data-op=pl-all]')
    p.fill('#gtMinutes', '17')
    p.fill('#plFloor', '11:32')
    p.check('#plUrgent')
    expected = draft()
    assert expected[2:4] == ['11:32', True] and expected[6] == '17'
    p.click('[data-op=pl-settings]')
    assert draft() == expected
    p.click('[data-op=pl-preset][data-id=sales]')
    assert draft() == expected
    p.select_option('#plColor', 'status')
    p.select_option('#guiDensity', 'compact')
    p.click('[data-gx=cross]')
    p.click('[data-gx=map]')
    for key, n in (('height', 74), ('width', 213)):
        p.eval_on_selector(f'[data-ga-size={key}]', "(el,n)=>{el.value=n;el.dispatchEvent(new Event('input',{bubbles:true}))}", n)
    saved = dimensions()
    assert saved == ['compact', 'order', 'status', '74', '213', 'true', True], saved
    open_views()
    name = '朝会<確認>&"'
    p.fill('#pvName', name)
    p.click('#pvSave')
    assert name in p.inner_text('#pvList') and not p.locator('#pvList img').count()
    p.fill('#pvName', name)
    p.click('#pvSave')
    assert '同じ名前' in p.inner_text('#pvStatus')
    assert len(state()['items']) == 1
    assert all(v not in str(state()) for v in ('H104', '11:32', 'publisher', 'full', 'actor'))
    p.select_option('#pvStart', '3')
    answers.append('朝会用')
    op('rename')
    assert state()['start'] == '朝会用'
    for w in [320, 390, 768, 1366]:
        p.set_viewport_size({'width': w, 'height': 768})
        assert p.evaluate("""()=>[pvDialog,document.querySelector('.pvBody')].every(n=>n.scrollWidth<=n.clientWidth)""")
    op('use', 1)
    assert draft() == expected and p.get_attribute('#plSecond', 'data-mode') == 'person'
    open_views()
    op('back')
    assert dimensions() == saved and draft() == expected
    use(0)
    assert p.get_attribute('#workshop', 'data-density') == 'large'
    open_views()
    answers.append(False)
    op('replace')
    assert state()['items'][0]['view']['density'] == 'compact'
    p.keyboard.press('Escape')
    p.wait_for_function("document.activeElement.id==='pvOpen'")
    assert record() == before
    p.reload()
    p.wait_for_selector('#pvOpen')
    p.click('[data-op=pl-settings]')
    assert dimensions() == saved and p.input_value('#plSearch') == ''
    assert p.input_value('#plFloor') != '11:32' and not p.is_checked('#plUrgent')
    print('PASS layout, drafts, local-only data, startup, keyboard, 320–1366 px', flush=True)

    use(2)
    assert p.input_value('#plSort') == 'margin' and p.input_value('#plColor') == 'due'
    open_views()
    answers.append(True)
    op('replace')
    assert state()['items'][0]['view']['board']['color'] == 'due'
    answers.append(True)
    op('delete')
    assert state() == {'items': [], 'start': ''}
    p.evaluate("k=>localStorage.setItem(k,JSON.stringify({items:[],start:'現場'}))", KEY)
    p.fill('#pvName', '別画面の変更を検出')
    p.click('#pvSave')
    assert '別の画面' in p.inner_text('#pvStatus') and state()['start'] == '現場'
    op('close')
    open_views()
    answers.extend([False, True])
    op('reset')
    assert state() and p.is_visible('#pvDialog')
    op('reset')
    assert state() is None and not p.locator('#pvDialog').count()
    assert p.get_attribute('#workshop', 'data-density') == 'standard' and record() == before
    assert not p.evaluate("""()=>Object.keys(localStorage).some(k=>k.startsWith('OpenFactoryAPS.board.')||k==='OpenFactoryAPS.gantt.size.v1')""")
    p.click('#gfOpen')
    p.fill('#gfQuery', 'H104-1-A')
    p.keyboard.press('Enter')
    p.wait_for_selector('#gfTrail')
    assert p.is_disabled('#pvOpen')
    p.keyboard.press('Escape')
    p.wait_for_selector('#pvOpen:enabled')
    p.click('[data-op=pl-mark][data-id="H104-1-A"]')
    p.click('[data-op=pl-mark][data-id="H104-1-I"]')
    p.click('[data-op=pl-shift][data-id="1"]')
    trial = p.inner_text('#plPane')
    use(2)
    assert p.is_visible('[data-op=pl-apply]') and trial == p.inner_text('#plPane') and record() == before
    print('PASS overwrite, delete, stale tab, reset, temporary search, live trial', flush=True)

    # Force a failed local migration so the real board opens in viewer mode.
    p.evaluate("""k=>{
        localStorage.setItem('OpenFactoryAPS.v24.staff','[]');
        localStorage.setItem(k,'{');
    }""", KEY)
    p.add_init_script("""const original=Storage.prototype.setItem;
        Storage.prototype.setItem=function(k,v){
          if(k==='OpenFactoryAPS.v25.staff'||k==='OpenFactoryAPS.board.views.v1')throw Error('full');
          return original.call(this,k,v);
        };""")
    p.reload()
    p.wait_for_selector('#pvOpen')
    assert '読取専用' in p.inner_text('#swTools')
    open_views()
    assert p.is_disabled('#pvSave') and '読み取れません' in p.inner_text('#pvStatus')
    answers.append(True)
    op('reset')
    open_views()
    p.fill('#pvName', 'テスト')
    p.click('#pvSave')
    assert '保存できません' in p.inner_text('#pvStatus') and state() is None
    op('use', 1)
    assert p.is_disabled('[data-op=issue]') and not p.locator('#plFloor,[data-op=pl-multi]').count()
    assert p.evaluate("localStorage.getItem('OpenFactoryAPS.v24.staff')") == '[]'
    assert not errors and not answers and not requests, (errors, answers, requests)
    print('PASS read-only role, damaged storage, failed save, no external requests', flush=True)


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.environ.get('APS_CHROMIUM') or None)
        check(browser.new_page(viewport={'width': 1366, 'height': 900}, locale='ja-JP'))
        browser.close()
