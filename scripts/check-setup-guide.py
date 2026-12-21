"""Offline first-run workflow. Fresh browser profile, fictional workbooks only."""
import os
import sys
from io import BytesIO
from pathlib import Path

from openpyxl import Workbook
from playwright.sync_api import sync_playwright

HTML = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path(__file__).resolve().parents[1] / 'dist/board.html'


def sheet(title, header, row):
    workbook = Workbook()
    ws = workbook.active
    ws.title = title
    ws.append(header)
    ws.append(row)
    data = BytesIO()
    workbook.save(data)
    return {'name': 'setup.xlsx', 'buffer': data.getvalue(),
            'mimeType': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}


def check(p):
    errors, requests, confirms = [], [], []
    p.set_default_timeout(90000)
    p.on('pageerror', lambda e: errors.append(str(e)))
    p.on('request', lambda r: requests.append(r.url) if r.url.startswith(('https:', 'http:')) else None)

    def decision(d):
        confirms.append(d.message)
        d.accept()

    p.on('dialog', decision)
    p.goto(HTML.as_uri())

    def click(op, item=''):
        selector = '[data-op="'+op+'"]'+('[data-id="'+item+'"]' if item else '')
        p.locator(selector).first.click()
        p.wait_for_function('!workshop.inert')

    def log(seed='blank'):
        return p.evaluate("s=>JSON.parse(localStorage.getItem('OpenFactoryAPS.v25.'+s)||'[]')", seed)

    def widths():
        for w in [320, 390, 960, 1366]:
            p.set_viewport_size({'width': w, 'height': 900})
            assert p.evaluate("""()=>document.documentElement.scrollWidth<=innerWidth+1&&
               [...document.querySelectorAll('.gsPage,.gsLayout,.gsCard,.gsSteps')].every(e=>e.scrollWidth<=e.clientWidth+1)"""), w

    def simulate():
        click('gs-check')
        assert p.is_visible('[data-op=gs-save]'), (p.inner_text('#gsError'), errors)
        assert '承認後の見込み' in p.inner_text('#gsPreview')

    def excel(selector, data):
        p.set_input_files(selector, data)
        p.wait_for_function('!workshop.inert')

    p.select_option('#swSeed', 'blank')
    click('tab', 'setup')
    widths()
    click('gs-example', 'gather')
    p.fill('#gsmachineName', 'テスト設備ABC')
    p.check('#gscalendar')
    p.wait_for_selector('#gsstart')
    p.fill('#gsto', '11:00')
    click('gs-next')
    assert '休憩' in p.inner_text('#gsError')
    p.fill('#gsto', '13:00')
    click('gs-next')
    click('gs-next')
    widths()
    p.fill('#gsinputs0qty', '998')
    click('gs-next')
    assert '等長' in p.inner_text('#gsError')
    p.fill('#gsinputs0qty', '1000')
    click('gs-next')
    simulate()
    assert 'テスト設備ABC' in p.inner_text('.gsCard') and not log()
    assert '300〜540分' in p.inner_text('#gsPreview')
    p.click('.gsAI summary')
    p.select_option('#gstopic', 'dice')
    prompt = p.input_value('#gsPrompt')
    assert 'CHIP*120' in prompt and 'テスト設備ABC' not in prompt and 'BUNDLE' not in prompt
    assert p.locator('[data-op=gs-save]').count() == 1
    widths()
    p.fill('#gsreason', '再検査用')
    assert not p.locator('[data-op=gs-save]').count()
    click('gs-back')
    assert p.input_value('#gsinputs0qty') == '1000'
    click('gs-next')
    simulate()
    click('gs-save')
    assert len(log()) == 1 and log()[0]['command']['type'] == 'master_draft'
    click('tab', 'catalog')
    assert 'テスト設備ABC' not in p.inner_text('#swContent')
    click('tab', 'engineering')
    click('ec-submit')
    p.fill('#ecDecision', '確認済み')
    click('ec-approve')
    click('tab', 'catalog')
    assert 'テスト設備ABC' in p.inner_text('#swContent') and len(log()) == 3
    print('PASS gathering, time ranges, validation, privacy, 4 widths, review and approval', flush=True)

    # Use a second existing dataset to exercise the two Excel paths.
    p.select_option('#swSeed', 'delivery')
    click('tab', 'setup')
    click('gs-file')
    header = ['勤務帯', '設備コード']
    bad = sheet('設備勤務', header, ['不明な時刻', 'MC06'])
    excel('#gsFile', bad)
    message = p.inner_text('#gsError')
    assert all(s in message for s in ('設備勤務', 'A2', '勤務帯', '0-240'))
    assert p.is_disabled('[data-op=gs-next]')
    # A later shift must show indirect delivery changes, even on orders
    # that do not use this machine directly. Use an optional workbook on disk.
    shift_book = sys.argv[2] if len(sys.argv) > 2 else sheet('設備勤務', header, ['420-1440', 'MC06'])
    excel('#gsFile', shift_book)
    click('gs-next')
    p.fill('#gsid', 'TIMETEST')
    p.press('#gsid', 'Tab')
    assert p.evaluate("document.activeElement.id") == 'gsreason'
    p.fill('#gsreason', '稼働時間を比較')
    assert p.input_value('#gsid') == 'TIMETEST' and p.input_value('#gsreason') == '稼働時間を比較'
    simulate()
    result = p.inner_text('#gsPreview')
    assert all(t in result for t in ['420〜1440分', '製番別の納入見込　悪化 3件',
                                     '日程・担当などの変化', '納入遅れ計', '755 分']), result
    for name, before, after, minutes in [('H101', '10:00', '16:00', 300),
                                          ('H102', '10:15', '16:05', 245),
                                          ('H103', '10:50', '16:30', 210)]:
        row = p.locator('#gsPreview .ecImpact tr').filter(has_text=name).first
        cells = row.locator('td').all_inner_texts()
        assert cells == [name, before, f'{after}（{minutes}分遅れ）　要確認'], cells
    assert not log('delivery')
    widths()
    print('PASS MC06, three later deliveries, 755 minutes, no writes', flush=True)
    click('gs-back')
    excel('#gsFile', bad)
    assert p.is_disabled('[data-op=gs-next]') and not p.locator('[data-op=gs-save]').count()
    click('tab', 'engineering')
    click('ec-tab', 'bulk')
    excel('#ecFile', bad)
    assert 'A2' in p.inner_text('#ecPreview') and not p.locator('[data-op=ec-draft]').count()
    click('tab', 'excel')
    regular = sheet('材料', ['数量', 'ロット番号', '品目コード'], ['1.5', 'TEST01', 'X'])
    excel('#catFile', regular)
    click('cat-preview')
    issue = p.inner_text('#catPreview')
    assert all(s in issue for s in ('A2', '数量', '半角整数'))
    assert not p.locator('[data-op=cat-commit]').count()
    assert not log('delivery')
    print('PASS regular import, master upload, sheet and original cell coordinates, no writes', flush=True)

    p.select_option('#swSeed', 'blank')
    click('tab', 'setup')
    click('gs-example', 'dice')
    for _ in range(3):
        click('gs-next')
    simulate()
    assert 'WAFER' in p.inner_text('.gsCard') and 'CHIP' in p.inner_text('.gsCard')
    click('gs-clear')
    click('gs-file')
    click('gs-try')
    click('gs-next')
    p.fill('#gsid', 'FIRST')
    p.fill('#gsreason', '架空例の確認')
    simulate()
    assert '設計BOM' in p.inner_text('#gsPreview') or '設計BOM' in p.locator('#gsPreview').text_content()
    assert len(log()) == 3 and not requests and not errors, (requests, errors, confirms)
    print('PASS dicing, built-in master workbook, no external requests or script errors', flush=True)


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv('APS_CHROMIUM') or None)
        check(browser.new_page(locale='ja-JP', viewport={'width': 1366, 'height': 900}))
        browser.close()
