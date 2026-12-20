"""Reproduce the independent delivery QA matrix against the release binary.

Run from a checkout after cargo build --release --locked. Checks the public
JSON interface, material and capacity invariants and rejection of bad events.
"""
from collections import Counter, defaultdict
from copy import deepcopy as cp
from itertools import product
import json
from pathlib import Path
import random
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
CLI = ROOT / "target" / "release" / ("schedule-core.exe" if sys.platform == "win32" else "schedule-core")
base = json.loads((ROOT / "examples/delivery.json").read_text(encoding="utf-8"))
demo = json.loads((ROOT / "examples/delivery-delay.json").read_text(encoding="utf-8"))
modes = ["base", "ga", "sa", "mix"]
stats = Counter()
cancel = dict(type='mrp_cancel', id='IN-101')


def run(events=(), method="base", expected=0, src=None, check=True):
    request = cp(src or demo)
    request["events"] = ([] if src is None else request["events"]) + list(events)
    request["method"] = method
    result = subprocess.run([CLI], input=json.dumps(request), text=True, encoding="utf-8",
                            capture_output=True, timeout=20)
    assert result.returncode == expected, (request, result.returncode, result.stderr)
    stats[expected] += 1
    if expected:
        return None
    data = json.loads(result.stdout)
    if check:
        try:
            verify(data)
        except AssertionError as error:
            raise AssertionError((request, error)) from error
    return data


def verify(s):
    """Check the three-step harness graph independently of the placement method."""
    t = s['state']['clock']
    ops = s['delivery']['operations']
    orders = s['delivery']['orders']
    machines = defaultdict(list)
    legs = defaultdict(dict)
    for o in ops:
        a, b, l = (o['a'], o['b'], o['lane'])
        legs[o['id'][:-1]][o['id'][-1]] = o
        assert (a is None) == (b is None), 'missing time'
        if a is None:
            assert o['reason'], 'no reason'
            continue
        assert t <= a < b <= 44640, 'schedule bounds'
        assert all((v['at'] is not None and v['at'] <= a for v in o['material'])), 'before delivery'
        assert all((e <= a or b <= z for z, e in machines[l] + s['closed'][l])), 'overlap'
        machines[l].append((a, b))
    for legs1 in legs.values():
        for k, j in [('G', 'A'), ('A', 'I')]:
            m, n = (legs1[k], legs1[j])
            assert n['a'] is None or (m['b'] is not None and m['b'] <= n['a']), 'predecessor'
            assert set(m['supplies']) <= set(n['supplies']), 'trace'
    for k, z in orders.items():
        subset = [g for g in ops if g['group'] == k]
        if not subset:
            assert z['eta'] is None
            continue
        assert z['jobs'] == len(subset) and z['blocked'] == sum((g['a'] is None for g in subset)), 'count'
        if z['blocked']:
            assert z['eta'] == z['finish'] == z['margin'] is None, 'false ETA'
        else:
            assert z['finish'] == max((g['b'] for g in subset)) and z['eta'] == z['finish'] + z['shipping'] and (z['margin'] == z['due'] - z['eta']), 'ETA'
            assert z['before'] is None or z['delta'] == z['eta'] - z['before'], 'delta'
    for report in [s['mrp'], s['delivery']['capacity']]:
        if report is None:
            continue
        for m in report['items'].values():
            bal = proj = m['free']
            for r in m['rows']:
                bal += r['incoming'] - r['gross']
                proj += r['incoming'] - r['gross'] + r['suggested']
                assert r['balance'] == bal and r['projected'] == proj and (r['at'] >= t), 'balance'
    for k, su in s['state']['mrp']['supplies'].items():
        assert su['remaining'] == su['qty'] - sum((v['qty'] for v in su['receipts'])), 'incorrect remaining'
    lots = s['state']['lots']
    p = Counter()
    for w in s['state']['work']:
        for v, i in zip(w['inputs'], w['spec']['inputs']):
            p[v] += i['qty']
    assert p == Counter({k: l['reserved'] for k, l in lots.items()}), 'reservation'


def reschedule(at):
    return dict(type='mrp_reschedule', id='IN-101', at=at)


def clock(at):
    return dict(type='mrp_time', at=at)


def receive(qty, at, lot='PART'):
    return dict(type='mrp_receive', id='IN-101', lot=lot, qty=qty, at=at)


def alternate(qty, at):
    return dict(type='mrp_supply', id='NEXT', item='RED', qty=qty, at=at)


def rebind(lot):
    return dict(type='mrp_rebind', job='H101-1-G', supply='IN-101', lot=lot)


def boundaries():
    run(src=base)
    run(src=demo)
    for x in [
            [reschedule(-1)],
            [reschedule(44641)],
            [reschedule(30)],
            [reschedule(2 ** 64)],
            [reschedule('1')],
            [receive(0, 0)],
            [receive(2001, 50)],
            [receive(1000, 10, 'R-01')],
            [cancel, cancel],
            [cancel, reschedule(100)],
            [cancel, receive(1000, 30)],
            [receive(2000, 30), reschedule(60)],
            [clock(0)],
            [clock(44640)],
            [clock(35), reschedule(25)],
            [clock(35), receive(1, 30)],
            [alternate(999, 200), rebind('@NEXT')],
            [rebind('R-01')],
            [rebind('B-01')],
            [rebind('@IN-101')],
            [rebind('@BAD')], [dict(type='start', id='H101-1-G', at=30)]]:
        run(x, expected=2)
    for m in modes:
        for t in [0, 1, 29, 31, 59, 90, 109, 115, 116, 134, 135, 136, 149, 150, 151, 164, 165, 166, 179, 180, 181, 209, 210, 211, 219, 220, 221, 270, 280, 44550, 44580, 44581, 44610, 44611, 44639, 44640]:
            run([reschedule(t)], m)
        for t in [1, 29, 30, 31, 200, 44580, 44639]:
            run([clock(t)], m)
        for x in [
            [cancel],
            [cancel, alternate(1000, 100), rebind('@NEXT')],
            [alternate(2000, 100), rebind('@NEXT')],
            [receive(999, 0), receive(1001, 30, 'PART2')],
            [receive(501, 0), receive(499, 30, 'PART2'), cancel],
            [receive(1500, 10), cancel],
            [receive(1000, 30), reschedule(200)],
            [receive(1000, 31), reschedule(200)]]:
            run(x, m)
        for q, t in product([1, 499, 999, 1000, 1001, 1500, 1999, 2000], [0, 29, 30, 31, 200, 44590, 44640]):
            run([receive(q, t)], m)


def calendars():
    random.seed(77)
    r = random.randrange
    c = random.choice
    # Include missing skill, shared tool, frozen work, holidays and downtime.
    for i in range(420):
        req = c([[], [dict(skill='S', tool='ONE', code=v, alternatives=[7]) for v in ['FIT', 'TEST', 'BUNDLE']]])
        rules = dict(
            freeze=c([0, 0, 0, 0, 60, 120]), processes=req,
            workers=c([[], [dict(id='W01', skills=['S'])]]), holidays=c([[], [], [], [0], [1]]),
            stops=[dict(lane=c([0, 5, 6, 7]), start=r(0, 150), end=r(151, 480), reason='STOP')],
            shifts=[dict(lane=0, start=0, end=r(20, 300))])
        e = [dict(type='rules', rules=rules), c([cancel, reschedule(r(31, 500)), receive(r(1, 2001), r(0, 70)), clock(r(1, 50))])]
        if r(3) == 1:
            e.extend([alternate(3000, 170)])
        if r(5) == 0:
            demands = [dict(id=k, kind='route', route='HNS', revision=1,
                            sets=r(1, 5), due=r(1, 400)) for k in ('H103', 'H104')]
            e.append(dict(type='mrp_plan', plan=dict(policies=[], demands=demands)))
        s = run(e, method='base' if i < 300 else modes[i % 4])
        if not s:
            continue
        if req:
            windows = []
            for o in s['delivery']['operations']:
                a, b = (o['a'], o['b'])
                if a is None:
                    continue
                if any((z < b and a < t for z, t in windows)):
                    raise AssertionError(('simultaneous one tool', e))
                if not rules['workers']:
                    raise AssertionError(('worker missing', e))
                windows.append((a, b))


def regressions():
    # Three operations per set. A projected 54th set exceeds the 160-operation limit.
    for n in [53, 54, 160, 161, 0]:
        d = cp(base)
        d['events'][1]['plan']['demands'][2]['sets'] = n
        s = run(src=d, expected=0 if n in [53, 54, 160] else 2)
        if s:
            assert len(s['delivery']['operations']) == (165 if n == 53 else 6)
    for m in modes:
        d = cp(base)
        d['events'][1]['plan']['demands'][0]['sets'] = 2
        d['events'][3]['batch']['orders'][0]['sets'] = 2
        d['events'][2]['qty'] = 3000
        for e in [
            [receive(1000, 50), receive(2000, 55, 'SEC')],
            [receive(1500, 0), receive(1500, 10, 'SEC')],
            [receive(1000, 20), cancel, alternate(2000, 100), rebind('@NEXT')],
            [cancel, alternate(2000, 100), rebind('@NEXT')]]:
            s = run(e, method=m, src=d)
            assert (s['delivery']['orders']['H101']['eta'] is None) == (e[0].get('qty') == 1500)
    a = dict(lane=0, setup=0, family='BUNDLE', worker=None, tool=None)

    def start(t):
        return dict(type='start', id='H101-1-G', at=t, assigned=a)

    def finish(t, n):
        return dict(type='finish', id='H101-1-G', at=t, counts=[dict(good=n, hold=1000 - n, scrap=0)])
    for x in [[start(30)], [start(29)],
            [receive(1000, 30), start(29)],
            [receive(999, 30), start(31)],
            [cancel, start(50)],
            [receive(1000, 30), start(30), finish(30, 1000)]]:
        run(x, expected=2, check=False)
    for m in modes:
        for n in [None, 0, 999, 1000]:
            e = [receive(1000, 30), start(30)] + ([finish(60, n)] if n is not None else []) + [reschedule(125)]
            v = run(e, m, check=False)
            h = v['delivery']['orders']['H101']
            assert bool(h['eta']) == (n is None or n == 1000)
            assert h['supplies'] == ['IN-101'] and v['mrp']['items']['RED']['reserved'] == 1000
    for m in modes:
        d = cp(base)
        d['events'][3]['batch']['orders'][0]['lots']['B'] = '@IN-B'
        d['events'].insert(3, dict(type='mrp_supply', id='IN-B', item='BLUE', qty=1000, at=30))
        cancelled = [cancel, dict(type='mrp_cancel', id='IN-B'), alternate(1000, 100)]
        r = rebind('@NEXT')
        b = dict(rebind('B-01'), supply='IN-B')
        for binds in [[], [r], [b], [r, b], [b, r]]:
            s = run(cancelled + binds, src=d, method=m)
            assert s is not None
            op = s['delivery']['operations'][0]
            assert [v['lot'] for v in op['material']] == ['@NEXT' if r in binds else '@IN-101', 'B-01' if b in binds else '@IN-B']
            assert (s['delivery']['orders']['H101']['eta'] is None) == (len(binds) < 2)
            if len(binds) == 2:
                assert op['a'] >= 100
        d = cp(base)
        del d['events'][4]
        for at in [44639, 44585, 30, 44580, 44581, 44640]:
            s = run([receive(2000, at)], src=d, method=m)
            if at > 44580:
                assert all((z['eta'] is None for z in s['delivery']['orders'].values()))
            if at == 30:
                assert all((z['eta'] for z in s['delivery']['orders'].values()))
            if at == 44580:
                assert 44640 in [z['finish'] for z in s['delivery']['orders'].values()]
        for n in [2, 3, 4]:
            d = cp(base)
            d['events'][1]['plan']['demands'][2]['sets'] = n
            d['events'][2]['qty'] = (n + 1) * 1000
            s = run(src=d, method=m)
            planned = Counter()
            for op in s['delivery']['operations']:
                if op['forecast']:
                    for v in op['material']:
                        assert v['qty'] == dict(RED=1000, BLUE=1000, TERM=4, CASE=1)[v['item']]
                        planned[v['item']] += v['qty']
            assert planned == Counter({k: v['gross'] for k, v in s['mrp']['items'].items()})


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Assertions must be enabled.")
    boundaries()
    calendars()
    regressions()
    assert stats == {0: 941, 2: 30}, stats
    print("971 delivery cases passed", dict(stats))
