"""Independent minute-grid audit of seeded labor plans. Uses no scheduler code."""
from collections import defaultdict
import json
import os
from pathlib import Path
import random
import subprocess

ROOT = Path(__file__).resolve().parents[1]
CLI = ROOT / 'target' / 'release' / ('schedule-core.exe' if os.name == 'nt' else 'schedule-core')
EXAMPLE = json.loads((ROOT / 'examples' / 'workforce.json').read_text(encoding='utf-8'))
RNG = random.Random(240024)


def inside(t, windows):
    return any(a <= t < b for a, b in windows)


def audit(v):
    rules = v['state']['rules']
    policy = rules['labor']
    staff = {w['id']: w for w in rules['workers']}
    processes = {p['code']: p for p in rules['processes']}
    assignments = defaultdict(list)
    machines = set()
    deadlines, finishes = {}, {}
    for row, work in zip(v['schedule'], v['state']['work'], strict=True):
        assert row['id'] == work['id'] and row['status'] == 'pending', row
        ticket = '#' + work['ticket']
        deadlines[ticket] = min(deadlines.get(ticket,work['due']), work['due'])
        finishes[ticket] = max(finishes.get(ticket,0), row['b'])
        code = work['spec']['code']
        process = processes[code]
        crew = process['crew']
        a, b, lane, team = row['a'], row['b'], row['lane'], row['team']
        assert b - a == team['duration'] and team['load'] == row['setup'] == crew['load']
        assert team['unload'] == crew['unload']
        bounds = [a, a + team['load'], b - team['unload'], b]
        for t in range(a, b):
            assert (lane, t) not in machines and t // 1440 not in rules.get('holidays', [])
            machines.add((lane, t))
        coverage = defaultdict(set)
        speeds = []
        for duty in team['duties']:
            who, phase = duty['worker'], duty['phase']
            person = staff[who]
            profile = person['profile']
            key = crew['skills'][phase] or process['skill']
            assert key in person['skills']
            assert not profile['support'] or policy['support']
            assert duty['shared'] == (phase == 1 and crew['monitor'])
            assert bounds[phase] <= duty['a'] < duty['b'] <= bounds[phase + 1]
            if phase == 1:
                speeds.append(profile['efficiency'].get(key, 100))
            for t in range(duty['a'], duty['b']):
                assert who not in coverage[t]
                coverage[t].add(who)
                assignments[who, t].append(duty['shared'])
        for phase, n in enumerate(crew['counts']):
            for t in range(bounds[phase], bounds[phase + 1]):
                assert len(coverage[t]) == n
        speed = 100 if crew['monitor'] or crew['handover'] or not speeds else min(speeds)
        assert bounds[2] - bounds[1] == (work['spec']['minutes'] * 100 + speed - 1) // speed
    regular = overtime = extra = support = 0
    for (who, t), shared in assignments.items():
        w = staff[who]
        p = w['profile']
        d, minute = divmod(t, 1440)
        normal = next((x['shifts'] for x in p['roster'] if x['day'] == d), w['shifts'])
        assert not inside(t, w.get('absences', []))
        assert len(shared) == 1 or (all(shared) and len(shared) <= p['parallel'])
        support += int(p['support'])
        if inside(t, p['extra']):
            assert policy['overtime'] and not inside(minute, normal)
            extra += 1
            overtime += p['wage'] * policy['overtime_percent']
        else:
            assert inside(minute, normal)
            regular += p['wage'] * 100
    regular, overtime = [(cost + 3000) // 6000 for cost in (regular, overtime)]
    # This fixture has no shipping lead time. The staffing score uses job
    # completion; release eligibility for split wire outputs is a separate test.
    orders = v['delivery']['orders']
    assert orders.keys() == deadlines.keys()
    for ticket, order in orders.items():
        assert order['due'] == deadlines[ticket] and order['shipping'] == 0
        if ticket in {'#W101', '#W102'}:
            assert order['blocked'] and order['margin'] is None and order['eta'] is None
        else:
            assert order['eta'] == finishes[ticket]
            assert order['margin'] == deadlines[ticket] - finishes[ticket]
    late = sum(max(finishes[k] - deadlines[k], 0) for k in finishes)
    horizon = max(r['b'] for r in v['schedule'])
    available = sum(t // 1440 not in rules.get('holidays', []) for t in range(horizon))
    capacity = available * len(v['lanes'])
    idle = capacity - len(machines)
    score = ((regular + overtime) * policy['labor_percent'] + 50) // 100 + policy['late'] * late + policy['idle'] * idle
    expected = dict(regular=regular, overtime=overtime, minutes=len(assignments), extra_minutes=extra,
                    support_minutes=support, late=late, busy=len(machines), capacity=capacity, idle=idle,
                    total=score, blocked=0)
    assert v['workforce'] == expected, (v['workforce'], expected)
    return len(assignments)


def sample(i):
    rules = json.loads(json.dumps(EXAMPLE['events'][0]['rules']))
    if i:
        rules['labor'].update(support=bool(i % 2), overtime=bool(i & 2),
                              overtime_percent=RNG.choice([100, 125, 148, 175]),
                              labor_percent=RNG.randrange(0, 201), idle=RNG.randrange(0, 12),
                              late=RNG.randrange(0, 351))
        staff = {w['id']: w for w in rules['workers']}
        for w in staff.values():
            p = w['profile']
            p['wage'] = RNG.randrange(1150, 3350)
            if 'ASM' in w['skills']:
                p['efficiency'] = {'ASM': RNG.choice([80, 100, 125, 140])}
        staff['P03']['profile']['parallel'] = 1 + i % 3
        if i % 7 == 0:
            rules['holidays'] = [1]
        if i % 5 == 0:
            staff['P02']['absences'] = [[10, 35], [170, 180]]
        if i % 3 == 0:
            staff['P08']['profile']['roster'] = [{'day': 0, 'shifts': [[130, 255], [270, 465]]}]
    method = {97: 'ga', 98: 'sa', 99: 'mix'}.get(i, 'base')
    return dict(schema='aps.workshop.v1', seed='ready', events=[dict(type='rules', rules=rules)], method=method)


if __name__ == '__main__':
    minutes = 0
    for index in range(100):
        try:
            result = subprocess.run([CLI], input=json.dumps(sample(index)).encode(), capture_output=True, check=False)
            assert result.returncode == 0, result.stderr.decode()
            minutes += audit(json.loads(result.stdout))
        except Exception as e:
            raise AssertionError(f'case {index} failed') from e
    print(f'100 workforce cases, 1,400 operations and {minutes:,} person-minutes cross-checked')
