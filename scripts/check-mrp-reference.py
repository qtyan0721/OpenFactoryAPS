"""Reproduce the 635 synthetic MRP QA cases with the release CLI.

Run after cargo build --release --locked. The reference uses cumulative sums
at each deadline and longest suffixes of independently generated route DAGs.
No external packages or production data are required.
"""
from collections import Counter, defaultdict
from functools import lru_cache
from pathlib import Path
import copy
import json
import os
import random
import subprocess

ROOT = Path(__file__).resolve().parents[1]
CLI = ROOT / "target" / "release" / ("schedule-core.exe" if os.name == "nt" else "schedule-core")
sample = json.loads((ROOT / "examples" / "mrp.json").read_bytes())
original = sample["events"][0]
counts = Counter()
rng = random.Random(20260705)
ri, pick = rng.randint, rng.choice
B, T = 10**9, 44640


def execute(v, category, ok=True):
    p = subprocess.run([CLI], input=json.dumps(v), capture_output=True, text=True,
                       encoding="utf-8", timeout=20)
    assert p.returncode == (0 if ok else 2), (category, p.returncode, p.stderr)
    counts[category] += 1
    if ok:
        return json.loads(p.stdout)
    assert not p.stdout


def planning(v, raw, initial, incoming, policies, now, overdue, category):
    res = execute(v, category)
    assert res['state']['clock'] == now
    actual = res['mrp']['items']
    assert set(actual) == set(raw) | set(incoming) | set(policies) | set(overdue), [list(actual),
            list(raw), list(policies), list(incoming), list(overdue)]
    for item, m in actual.items():
        opening = sum(initial[item])
        p = policies.get(item, dict(lead=0, safety=0, min=1, multiple=1))
        orders = raw[item]
        arrival = incoming[item]
        ticks = sorted({max(now, a) for a, *_ in orders} | {a for a, *_ in arrival} | ({now} if p['safety'] else set()))
        assert [r['at'] for r in m['rows']] == ticks
        assert m['gross'] == sum((q for a, q, *_ in orders)) and m['free'] == opening and (not m['held']) and (not m['reserved'])
        assert m['overdue'] == overdue[item]
        # Recompute the cumulative balance from all events, without prior proposals.
        bought = 0
        lots = list(initial[item])
        slots = set()
        charged = 0
        for t, row in zip(ticks, m['rows']):
            need = [(a, q, k, st, sl, sz) for a, q, k, st, sl, sz in orders if max(a, now) == t]
            gross = sum((q for a, q, *_ in need))
            avail = opening + sum((q for a, q, _ in arrival if a <= t)) - sum((q for a, q, *_ in orders if a <= t))
            required = max(0, p['safety'] - avail - bought)
            amount = 0
            if required:
                amount = max(p['min'], required)
                amount += -amount % p['multiple']
            bought += amount
            lots.extend((q for a, q, _ in arrival if a == t))
            # Slot quantities are charged in full at first use. Cumulative
            # physical receipts, not proposed purchases, cover older shortages
            # before any newly arrived lot can be offered to this bucket.
            backlog = max(0, charged - opening - sum(q for a, q, _ in arrival if a < t))
            lots.sort()
            while backlog > 0 and lots:
                backlog -= lots.pop(0)
                if backlog < 0:
                    lots.insert(0, -backlog)
            risky = []
            for a, q, k, st, sl, sz in sorted(need, key=lambda x: (x[0], -x[5])):
                if sl and (k, sl) in slots:
                    continue
                charged += sz if sl else q
                lots.sort()
                if sl:
                    slots.add((k, sl))
                    q = sz
                    chosen = next((y for y in lots if y >= sz), None)
                    if chosen:
                        lots.remove(chosen)
                        if chosen > sz:
                            lots.append(chosen - sz)
                        continue
                    risky.append((k, sl))
                while q > 0 and lots:
                    q -= lots.pop(0)
                    if q < 0:
                        lots.insert(0, -q)
            assert sorted(risky) == sorted(((n['demand'], n['slot']) for n in row['needs'] if n['single_lot_risk']))
            due = min([a for a, *_ in need] or [t])
            expect = dict(at=t, need=due, release=due - p['lead'], incoming=sum((q for a,
                    q, _ in arrival if a == t)), gross=gross, balance=avail, projected=avail + bought,
                    net=required, suggested=amount, single_lot_risk=bool(risky))
            assert all((row[k] == v for k, v in expect.items())), (item, expect, row)
            assert sorted(((r['id'], r['qty'], r['kind']) for r in row['receipts'])) == sorted(((k,
                    q, 'supply') for a, q, k in arrival if a == t))
            assert sorted(((r['need'], r['qty'], r['demand'], r['step'], r['slot'],
                    r['slot_qty']) for r in row['needs'])) == sorted(need)
            counts['checked-rows'] += 1
        assert m['suggested'] == bought
    return res


def rndqty():
    return pick([1, 2, B, B - 1, ri(1, 50), ri(1, B)])


def rndat():
    return pick([0, 1, 120, 240, 600, T, ri(0, T)])


def mixed_plans():
    for i in range(400):
        v = dict(schema='aps.workshop.v1', seed='blank', method='base', events=[copy.deepcopy(original)])
        events = v['events']
        b = events[0]['batch']
        allitems = [m['code'] for m in b['items']]
        initial = defaultdict(list)
        raw = defaultdict(list)
        incoming = defaultdict(list)
        overdue = defaultdict(int)
        for j in range(ri(0, 10)):
            b['receipts'].append(dict(item=pick(allitems), qty=rndqty(), lot=f'LOT{j}'))
        for l in b['receipts']:
            initial[l['item']].append(l['qty'])
        supplies = {}
        for j in range(ri(0, 14)):
            key = f'S{j}'
            item = pick(allitems)
            q = rndqty()
            a = rndat()
            events.append(dict(type='mrp_supply', id=key, item=item, qty=q, at=a))
            supplies[key] = [item, q, a, False]
        now = 0
        for j in range(ri(0, 25)):
            keys = [k for k, (_, q, a, c) in supplies.items() if q and (not c)]
            if not keys:
                break
            key = pick(keys)
            item, q, a, _ = supplies[key]
            choice = ri(0, 5)
            if choice == 0:
                events.append(dict(type='mrp_cancel', id=key))
                supplies[key][3] = True
            elif choice == 1:
                newat = ri(now, T)
                if newat == a:
                    continue
                events.append(dict(type='mrp_reschedule', id=key, at=newat))
                supplies[key][2] = newat
            else:
                qrc = pick([q, ri(1, q), 1])
                lot = f'RCV{j}'
                now = pick([now, ri(now, min(now + 200, T)), max(now, a)])
                events.append(dict(type='mrp_receive', id=key, lot=lot, qty=qrc, at=now))
                initial[item].append(qrc)
                supplies[key][1] -= qrc
        for key, (item, q, a, c) in supplies.items():
            if q and (not c):
                if a < now:
                    overdue[item] += q
                else:
                    incoming[item].append((a, q, key))
        demands = []
        for j in range(ri(1, 24)):
            key = f'D{j}'
            due = rndat()
            if pick([False, True, True]):
                item = pick(allitems)
                q = rndqty()
                demands.append(dict(kind='item', id=key, item=item, qty=q, due=due))
                raw[item].append((due, q, key, '', '', 0))
            else:
                n = pick([1, 2, 160, ri(1, 160)])
                due = max(1, due)
                demands.append(dict(kind='route', id=key, route='HNS', sets=n, due=due, revision=1))
                for item, lead, step, pos, q in [('RED', 60, 'G', 'R', 1000),
                        ('BLUE', 60, 'G', 'B', 1000), ('TERM', 30, 'A', 'T', 4), ('CASE', 30, 'A', 'C',
                        1)]:
                    raw[item].append((due - lead, q * n, key, step, pos, q * n))
        policies = {x: dict(item=x, safety=pick([0, rndqty()]), min=rndqty(),
                multiple=rndqty(), lead=rndat()) for x in allitems if pick([True, False])}
        plan = dict(demands=demands, policies=list(policies.values()))
        if i % 2:
            v['mrp_preview'] = plan
        else:
            events.append(dict(type='mrp_plan', plan=plan))
        try:
            res = planning(v, raw, initial, incoming, policies, now, overdue, 'random')
            assert res['mrp']['trial'] == (i % 2 == 1)
            assert res['state']['mrp']['plan'] == (dict(demands=[], policies=[]) if i % 2 else plan)
            for key, (item, q, a, c) in supplies.items():
                supply = res['state']['mrp']['supplies'][key]
                assert (supply['remaining'], supply['at'], supply['cancelled']) == (q, a, c)
                assert sum((x['qty'] for x in supply['receipts'])) + q == supply['qty']
        except Exception:
            print('failed i', i)
            raise


def branching_routes():
    def part(code, q):
        return dict(item=code, qty=q)
    for itr in range(120):
        batch = dict(items=[dict(code=x, name=x, unit='個') for x in ['IN', 'TMP',
                'SUP', 'OUT']], masters=[], routes=[], receipts=[dict(lot='IN1', item='IN',
                qty=5000), dict(lot='SU1', item='SUP', qty=5000)])
        initial = defaultdict(list, {'IN': [5000], 'SUP': [5000]})
        n = ri(3, 20)
        dur = {}
        steps = []
        targets = defaultdict(list)
        parts = {}
        for j in range(n):
            code = f'M{j}'
            key = f'K{j}'
            parents = [] if j == 0 else [0] if j < 3 else rng.sample(range(j), ri(1, min(j, 3)))
            for p in parents:
                targets[p].append(j)
            parts[j] = [part('IN', 500)] if j == 0 else [part('TMP', 1)] * len(parents)
            parts[j].append(part('SUP', ri(1, 50)))
            outputs = [part('TMP', 100)]
            for rev in [1, 2]:
                dur[rev, j] = ri(1, 720)
                batch['masters'].append(dict(code=code, name=f'組付{j}第{rev}版',
                        kind='assemble', revision=rev, machine='MC06', minutes=dur[rev, j], inputs=parts[j],
                        outputs=outputs))
            steps.append(dict(code=code, revision=1, key=key, sources=(['@PRE'] if j == 0 else [f'K{p}.1' for p in parents]) + ['@SUPPLY']))
        for rev in [1, 2]:
            across = [dict(s, revision=rev) for s in steps]
            rng.shuffle(across)
            batch['routes'].append(dict(code='R', revision=rev, name='分岐経路', steps=across))

        @lru_cache(None)
        def longest(rev, j):
            return dur[rev, j] + max([longest(rev, x) for x in targets[j]] or [0])
        raw = defaultdict(list)
        demands = []
        for rev in [1, 2]:
            q = ri(1, 160)
            due = pick([1, ri(1, T), ri(8000, T)])
            did = f'D{rev}'
            demands.append(dict(kind='route', id=did, route='R', revision=rev, sets=q, due=due))
            raw['IN'].append((due - longest(rev, 0), 500 * q, did, 'K0', 'PRE', 500 * q))
            slotq = sum((x[-1]['qty'] for x in parts.values())) * q
            for j in range(n):
                raw['SUP'].append((due - longest(rev, j), parts[j][-1]['qty'] * q, did, f'K{j}', 'SUPPLY', slotq))
        v = dict(schema='aps.workshop.v1', seed='blank', method='base', events=[dict(type='import',
                batch=batch), dict(type='mrp_plan', plan=dict(demands=demands, policies=[]))])
        try:
            r = planning(v, raw, initial, defaultdict(list), {}, 0, defaultdict(int), 'branch')
            assert 'TMP' not in r['mrp']['items']
        except Exception:
            print(itr)
            raise


def boundary_cases():
    def run(events, ok=True, seed='mrp', **kw):
        v = dict(schema='aps.workshop.v1', events=events, seed=seed, method='base', **kw)
        return execute(v, 'accepted' if ok else 'rejected', ok)

    def plan(d=(), p=()):
        return dict(type='mrp_plan', plan=dict(demands=d, policies=p))

    def item(**opts):
        return dict(dict(kind='item', id='DA', item='RED', qty=1, due=0), **opts)

    def route(**opts):
        return dict(dict(kind='route', id='RA', route='HNS', revision=1, sets=1, due=1), **opts)

    def policy(**opts):
        return dict(dict(item='RED', lead=0, safety=0, min=1, multiple=1), **opts)

    def supply(**opts):
        return dict(dict(type='mrp_supply', id='N', item='RED', qty=1, at=0), **opts)

    def receive(**opts):
        return dict(dict(type='mrp_receive', id='IN-001', lot='NEW', qty=4000, at=0), **opts)

    def change(**opts):
        return dict(dict(type='mrp_reschedule', id='IN-001', at=0), **opts)

    def cancel(**opts):
        return dict(dict(type='mrp_cancel', id='IN-001'), **opts)
    for f, k, vs in [(item, 'qty', [0, -1, B + 1, 1.2, True, [], None, '1', 2 ** 64]),
            (item, 'due', [-1, T + 1, 0.9, '1']), (item, 'id', ['', 'a', '-X', 'X' * 13,
            '_X', '123 ', None]), (item, 'item', ['', '赤線', 'NODEF']), (item, 'unit', ['mm',
            '本']), (route, 'kind', ['material', 'item', None]), (route, 'revision', [0,
            2, -1, 2 ** 64]), (route, 'sets', [0, -1, 161, 2 ** 64, 3.5]), (route, 'due',
            [-1, 0, T + 1]), (route, 'route', ['HNS1', '', None]), (policy, 'lead', [-1,
            T + 1]), (policy, 'safety', [-1, B + 1]), (policy, 'multiple', [-1, 0, B + 1]),
            (policy, 'min', [-1, 0, B + 1]), (policy, 'item', ['赤線', 'VOID']), (supply,
            'at', [-1, T + 1]), (supply, 'qty', [0, -1, B + 1]), (supply, 'id', ['IN-001',
            '-A', 'a', 'X' * 33]), (supply, 'item', ['赤線', 'DUMMY']), (supply, 'unit', ['mm']),
            (receive, 'qty', [-1, 0, 4001]), (receive, 'at', [-1, T + 1]), (receive, 'lot',
            ['R-01', 'X' * 33, 'abc', '']), (receive, 'item', ['RED']), (change, 'id', ['MISSING']),
            (change, 'at', [-1, T + 1, 300]), (cancel, 'id', ['MISSING'])]:
        for x in vs:
            row = f(**{k: x})
            cmd = plan([row]) if f in (item, route) else plan([], [row]) if f == policy else row
            run([cmd], False)
    for cmd in [plan([item(), item()]), plan([route(), item(id='RA')]), plan([],
            [policy(), policy()]), plan([item(id=f'I{i}') for i in range(65)]), sample['events'][1]]:
        run([cmd], False)
    for e in [[cancel(), cancel()], [cancel(), receive()], [cancel(), change()],
            [cancel(), supply(id='IN-001')], [receive(), receive(lot='R02', qty=1)], [receive(),
            cancel()], [receive(), change()], [receive(qty=3500), receive(qty=501, lot='ZZ')],
            [receive(qty=3500), receive(qty=500, lot='NEW')], [receive(at=5, qty=3500),
            receive(at=4, qty=1, lot='ZZ')], [receive(at=5, qty=3500), change(at=4)], [receive(at=5),
            supply(at=4)]]:
        run(e, False)
    raw = dict(type='receive', lot='D', material=dict(item='赤線', qty=1000, unit='本'))
    match = dict(type='receive', lot='D', material=dict(item='赤線', qty=1000, unit='mm'))
    run([raw], False)
    run([raw, original], False, seed='blank')
    run([match, original], True, seed='blank')
    run([dict(type='import', batch=dict(items=[dict(code='RA', name='赤線', unit='本')]))], False)
    run([dict(type='import', batch=dict(items=[dict(code='RED', name='赤線', unit='本')]))], False)
    run([dict(type='import', batch=dict(items=[dict(code='RA', name='赤線', unit='mm')]))], False)
    run([plan([item(qty=B, due=T, id='X' * 12), route(sets=160, due=T)], [policy(lead=T,
            min=B, multiple=B, safety=B)])])
    run([supply(id='X' * 32, at=T, qty=B), receive(id='X' * 32, at=T, qty=B,
            lot='Y' * 32), change(at=T), receive(at=T, lot='R-02')])
    r = run([plan([item(id=f'I{i}', qty=B) for i in range(64)])])
    assert r['mrp']['items']['RED']['gross'] == 64 * B
    r = run([plan([route()], [policy(lead=T)])])
    assert r['mrp']['items']['RED']['rows'][0]['need'] == -59
    assert r['mrp']['items']['RED']['rows'][0]['release'] == -59 - T
    for n in [128, 129]:
        items = [dict(code=f'I{i}', name=f'部材{i}', unit='本') for i in range(n)]
        r = run([dict(type='import', batch=dict(items=items)), plan([], [policy(item=x['code'],
                safety=B, multiple=B - 1) for x in items])], n <= 128, seed='blank')
        if n <= 128:
            assert all((x['suggested'] == 2 * (B - 1) for x in r['mrp']['items'].values()))
    batch = dict(items=[dict(code='Z', name='外部', unit='本'), dict(code='O', name='製品',
            unit='本')], masters=[dict(code='M', name='組立', kind='assemble', revision=1,
            machine='MC06', minutes=720, inputs=[dict(item='Z', qty=B)] * 16, outputs=[dict(item='O',
            qty=1)])], routes=[dict(code='R', name='工程列', revision=1, steps=[dict(code='M',
            revision=1, key=f'S{i}', sources=[f'@P{i}_{p}' for p in range(16)]) for i in range(64)])])
    ds = [route(id='A', route='R', sets=160), route(id='B', route='R', sets=160)]
    imp = dict(type='import', batch=batch)
    r = run([imp, plan(ds)], True, seed='blank')
    assert r['mrp']['items']['Z']['gross'] == B * 160 * 2048
    run([imp, plan(ds + [item(item='Z')])], False, seed='blank')


def lot_order():
    v = {'schema': 'aps.workshop.v1', 'seed': 'mrp', 'events': [], 'method': 'base'}
    for lot in ['AAA', 'ZZZ']:
        v['events'] = [{'type': 'import', 'batch': {'receipts': [{'lot': lot,
                'item': 'PAIR', 'qty': 500}]}}, {'type': 'plan', 'id': 'G', 'ticket': 'T', 'code': 'BUNDLE',
                'revision': 1, 'inputs': ['R-01', 'B-01'], 'due': 120}, {'type': 'plan', 'id': 'A',
                'ticket': 'T', 'code': 'FIT', 'revision': 1, 'inputs': ['G-1', 'T-01', 'C-01'],
                'due': 120}, {'type': 'start', 'id': 'G', 'at': 0}, {'type': 'finish', 'id': 'G',
                'at': 30, 'counts': [{'good': 0, 'hold': 1000, 'scrap': 0}]}]
        m = execute(v, 'lot-order')['mrp']['items']['PAIR']
        assert (m['free'], m['held'], m['reserved'], m['shortages']) == (500, 1000, 1000, {'G-1': 1000})


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Assertions must be enabled.")
    mixed_plans()
    rng.seed(20260705)
    branching_routes()
    boundary_cases()
    lot_order()
    assert counts["random"] == 400 and counts["branch"] == 120
    assert counts["accepted"] == 7 and counts["rejected"] == 106
    assert counts["lot-order"] == 2
    print("635 MRP cases passed", dict(counts))
