"""Independent enumeration for small cutting fixtures and browser acceptance."""
from itertools import product, permutations
from pathlib import Path
import json
import os
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
EXAMPLES = ROOT / 'examples'
HTML = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else ROOT / 'dist' / 'board.html'


def reference(q, stock):
    # Assign each piece to a physical reel, then enumerate all reel sequences.
    # The sample has neither machine stops nor previous jobs on its cutter.
    pieces = [i for i, d in enumerate(q['orders']) for _ in range(d['qty'])]
    winners = [None] * 3
    count = 0
    for assign in product(range(len(stock)), repeat=len(pieces)):
        for seq in permutations(sorted(set(assign))):
            end = waste = opened = 0
            ready = [0] * len(q['orders'])
            for k in seq:
                orders = [p for p, s in zip(pieces, assign) if k == s]
                cuts = len(orders) - 1 + int(q['trim'] > 0)
                used = sum(q['orders'][p]['length'] for p in orders)
                tail = stock[k] - used - cuts * q['kerf'] - q['trim']
                if tail < 0 or 0 < tail <= q['kerf']:
                    break
                if tail:
                    cuts += 1
                    tail -= q['kerf']
                waste += stock[k] - used - (tail if tail >= q['min_keep'] else 0)
                opened += stock[k]
                end += q['setup'] + q['per_cut'] * cuts
                for p in orders:
                    ready[p] = end
            else:
                count += 1
                late = [max(0, r - d['due']) for r, d in zip(ready, q['orders'])]
                delay = sum(late)
                n = sum(bool(v) for v in late)
                for k, objective in enumerate(((waste + delay*q['mm_per_minute'], delay, waste),
                                                (waste, delay, n), (delay, n, waste))):
                    score = (*objective, n, opened, end, len(seq))
                    if winners[k] is None or score < winners[k][0]:
                        winners[k] = score, (waste, delay)
    return count, [x[1] for x in winners]


def check_reference():
    stock = json.loads((EXAMPLES / 'cutting-stock.json').read_bytes())
    sizes = [e['material']['qty'] for e in stock['events'] if e['type'] == 'receive']
    original = json.loads((EXAMPLES / 'cutting.json').read_bytes())
    cli = ROOT / 'target' / 'release' / ('schedule-core.exe' if os.name == 'nt' else 'schedule-core')
    for rate in [1, 5, 20]:
        original['cut_preview']['mm_per_minute'] = rate
        n, best = reference(original['cut_preview'], sizes)
        result = json.loads(subprocess.check_output([str(cli)], input=json.dumps(original).encode()))
        costs = {goal: (v['cost']['loss'], v['cost']['delay'])
                 for v in result['cutting']['choices'] for goal in v['goals']}
        print('independent small instance', n, 'schedules, rate', rate, 'best', best, 'Rust', costs)
        assert [costs[k] for k in ['balanced','material','delivery']] == best


def check_browser(page):
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("dialog", lambda d: d.accept())
    page.set_default_timeout(20000)
    page.goto(HTML.as_uri())
    page.select_option('#swSeed', 'cutting')

    def click(op, key=None, error=False):
        selector = f'#workshop [data-op="{op}"]'
        if key:
            selector += f'[data-id="{key}"]'
        page.locator(selector).first.click()
        assert bool(page.locator('.swAlert').count()) == error, (op, page.inner_text('#swMessage'))
        assert not errors, errors

    def shot(name):
        if folder := os.environ.get("APS_SHOTS"):
            page.screenshot(path=str(Path(folder) / f'{name}.png'))

    shot('cut-entry')
    click('nest-compare')
    assert '96.92%' in page.inner_text('#nxOutput')
    assert page.locator('.nxChoices button').count() == 3
    assert page.locator('#swTools').inner_text().endswith('保存・接続')
    assert '更新 0' in page.inner_text('#swTools')
    shot('cut-result')
    click('nest-pick', '2')
    assert page.locator('.nxRail').count() == 3
    page.fill('#nxRate', '0')
    assert not page.locator('[data-op=nest-apply]').count()
    click('nest-compare', error=True)
    page.fill('#nxRate', '5')
    click('nest-none')
    click('nest-compare', error=True)
    click('nest-all')
    page.locator('.nxPaste summary').click()
    page.fill('#nxPaste', 'BAD\t1\t0\t08:10')
    click('nest-paste', error=True)
    assert page.locator('.nxOrder').count() == 3
    page.fill('#nxPaste', 'A-101\t600\t1\t08:16\nB-102\t800\t1\t08:40\nC-103\t400\t2\t09:00')
    click('nest-paste')
    click('nest-compare')
    page.set_viewport_size(dict(width=390, height=900))
    assert page.evaluate("document.documentElement.scrollWidth") <= 390
    click('nest-pick', '0')
    page.set_viewport_size(dict(width=1440, height=1160))
    click('nest-apply')
    assert '更新 1' in page.inner_text('#swTools')
    page.reload()
    assert page.input_value('#swSeed') == 'cutting'
    assert 'NEST1-01' in page.inner_text('#swContent')
    click('work', 'NEST1-01')
    assert '端面・短尺廃材込み 30 mm' in page.inner_text('#swContent')
    click('start')
    assert page.input_value('#trGrade0') == 'scrap'
    click('finish', error=True)
    page.select_option('#trGrade1', 'hold')
    page.select_option('#trGrade2', 'good')
    click('finish')
    assert '要確認' in page.inner_text('#swContent')
    click('lot', 'NEST1-01-2')
    page.fill('#swJudgeAt','09:30')
    page.fill('#swPass','600')
    page.fill('#swFail','0')
    page.fill('#swWhy','再検査済み')
    click('disposition')
    click('tab','cutting')
    assert '74 分遅れ' in page.inner_text('#swContent')
    assert not page.locator('#nxLots [data-lot="NEST1-01-2"]').count()
    assert page.locator('#nxLots [data-lot="NEST1-01-3"]').count()
    shot('cut-progress')
    click('nest-cancel', 'NEST1')
    assert '取消分あり' in page.inner_text('#swContent')
    assert page.locator('#nxLots [data-lot="R-01"]').count()
    print("Cutting comparison, editing, Excel, reservation, reload, late QA release, reuse and cancellation OK")


if __name__ == "__main__":
    from playwright.sync_api import sync_playwright
    check_reference()
    with sync_playwright() as pw:
        b = pw.chromium.launch(executable_path=os.getenv("APS_CHROMIUM"))
        check_browser(b.new_page(viewport=dict(width=1440, height=1160), locale="ja-JP"))
        b.close()
