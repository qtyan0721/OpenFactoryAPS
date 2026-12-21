"""Reproduce 40 synthetic cases with four two-step orders from the design review.

Run with the optimizer_preview example and schedule-core from the same build.
Uses only Python's standard library and a temporary directory.
"""
import argparse
import json
import random
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

STOPS = [(0, 10), (35, 50), (70, 90)]


def fixture(number):
    rng = random.Random(2026122100 + number)
    orders, routes, masters, conditions, jobs = [], [], [], [], []
    for i in range(4):
        a, b, c = rng.sample(range(3), 3)
        u, v = (rng.randrange(2, 9) * 5 for _ in range(2))
        release = rng.randrange(4) * 5
        due = release + u + v + rng.randrange(1, 11) * 5
        route = f"RT{i}"
        steps = []
        ops = [(u, [a, b]), (v, [rng.choice([a, b, c])])]
        jobs.append((release, due, ops))
        for j, (minutes, lanes) in enumerate(ops):
            code = f"P{i}{j}"
            masters.append(dict(code=code, revision=1, name=code, kind="process",
                                machine=f"MC{lanes[0]+1:02}", minutes=minutes,
                                inputs=[dict(item="WIP" if j else "RAW", qty=1)],
                                outputs=[dict(item="FG" if j else "WIP", qty=1)]))
            steps.append(dict(key=f"S{j}", code=code, revision=1, sources=["S0.1" if j else "@R"]))
        conditions.append(dict(code=f"P{i}0", alternatives=[b]))
        routes.append(dict(code=route, name=route, revision=1, steps=steps))
        orders.append(dict(id=f"J{i}", ticket=f"SO{i}", route=route, revision=1,
                           sets=1, not_before=release, due=due, lots={"R": "L1"}))
    setup = {(m, i, j): rng.randrange(4) * 5 for m in range(3)
             for i in range(8) for j in range(8) if i != j}
    rules = dict(processes=conditions, overrides=[],
                 stops=[dict(lane=m, start=a, end=b, reason="停止") for m, (a, b) in enumerate(STOPS)],
                 changes=[{"lane": m, "from": masters[i]["code"], "to": masters[j]["code"], "minutes": n}
                          for (m, i, j), n in setup.items() if n])
    batch = dict(items=[dict(code=k, name=k, unit="個") for k in ("RAW", "WIP", "FG")],
                 masters=masters, routes=routes, receipts=[dict(lot="L1", item="RAW", qty=4)])
    q = dict(schema="aps.workshop.v1", seed="blank", method="mix", events=[
        dict(type="import", batch=batch), dict(type="import", batch=dict(orders=orders)),
        dict(type="rules", rules=rules)])
    return q, jobs, setup


def audit(plan, jobs, setup):
    rows = {r["id"]: r for r in plan["schedule"]}
    assert len(rows) == 8
    lanes = [[] for _ in STOPS]
    delays, operations, changeover = [], [], 0
    for i, (release, due, ops) in enumerate(jobs):
        end = release
        for j, (duration, eligible) in enumerate(ops):
            r = rows[f"J{i}-1-S{j}"]
            m, a, b, s = (r[k] for k in ("lane", "a", "b", "setup"))
            assert r["status"] == "pending" and m in eligible
            assert end <= a and b == a + s + duration
            assert b <= STOPS[m][0] or a >= STOPS[m][1]
            lanes[m].append((a, b, 2 * i + j, s))
            operations.append(max(0, b - due))
            end, changeover = b, changeover + s
        assert plan["orders"][f"J{i}"] == {"eta": end, "margin": due - end}
        delays.append(max(0, end - due))
    for m, lane in enumerate(lanes):
        end, prev = 0, None
        for a, b, idx, s in sorted(lane):
            assert end <= a and s == setup.get((m, prev, idx), 0)
            end, prev = b, idx
    score = plan["score"]
    assert score["unknown"] == score["blocked"] == 0 and score["setup"] == changeover
    assert plan["late_operations"] == sum(t > 0 for t in operations)
    assert plan["operation_minutes"] == sum(operations)
    key = sum(t > 0 for t in delays), sum(delays)
    assert key == (score["late"], score["minutes"])
    return key


def solve(core, q, method, edit):
    q["method"] = method
    q["events"][2]["rules"]["overrides"] = [edit] if edit else []
    view = json.loads(subprocess.check_output([core], input=json.dumps(q).encode()))
    assert view["valid_forecasts"] and all(r["status"] == "pending" for r in view["schedule"])
    return view["schedule"]


def rank(rows, jobs, reference):
    # These 40 inputs have one last step per order and no transport time.
    delays = [max(0, rows[2 * i + 1]["b"] - job[1]) for i, job in enumerate(jobs)]
    return (sum(t > 0 for t in delays), sum(delays),
            sum(a != b for a, b in zip(rows, reference)), sum(r["setup"] for r in rows))


def verify(core, q, jobs, setup, view):
    """Independently rebuild all six schedules using only the regular CLI."""
    base = solve(core, q, "mix", None)
    assert base == view["current"]["schedule"]
    old = rank(base, jobs, base)
    assert audit(view["current"], jobs, setup) == old[:2]
    options = {("mix", None, None): base, ("base", None, None): solve(core, q, "base", None)}
    for i, (_, _, ops) in enumerate(jobs):
        row = base[2 * i]
        lane, = set(ops[0][1]) - {row["lane"]}
        edit = dict(id=row["id"], lane=lane)
        options[("mix", row["id"], lane)] = solve(core, q, "mix", edit)
    scores = [rank(rows, jobs, base) for rows in options.values()]
    limited = [s for s in scores if s[0] <= old[0] and s[1] <= old[1]]
    result = [old[:2]]
    for key, expected in (("proposal", min(scores)), ("guarded", min(limited))):
        plan = view[key]
        assert bool(plan) == (expected < old)
        if plan:
            edit = plan["override"] or {}
            rows = options[(plan["method"], edit.get("id"), edit.get("lane"))]
            assert rows == plan["schedule"] and rank(rows, jobs, base) == expected
            assert audit(plan, jobs, setup) == expected[:2]
            assert plan["score"]["changed"] == expected[2]
            assert plan["changed_jobs"] == [a["id"] for a, b in zip(base, rows) if a != b]
            affected = [{"id": k, "before": v, "after": plan["orders"][k]}
                        for k, v in view["current"]["orders"].items() if v != plan["orders"][k]]
            assert plan["affected_orders"] == affected
        result.append(expected[:2])
    return result


def main():
    if not __debug__:
        raise SystemExit("Assertions must be enabled")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("preview", type=Path)
    parser.add_argument("core", type=Path)
    args = parser.parse_args()
    results = []
    with TemporaryDirectory() as folder:
        path = Path(folder) / "trial.json"
        for i in range(40):
            q, jobs, setup = fixture(i)
            path.write_text(json.dumps(q), encoding="utf-8")
            x = json.loads(subprocess.check_output([args.preview, path, "4"]))
            assert x["tried"] == 4 and not x["truncated"] and not x["rejected"]
            row = verify(args.core, q, jobs, setup, x)
            results.append(row)
            if row[1] < row[0]:
                print(i, *row)
    for name, plans in zip(("mix", "proposal", "guarded"), zip(*results)):
        print(name, "late orders, total minutes:", *map(sum, zip(*plans)))
    print("improved out of 40:", sum(b < a for a, b, _ in results),
          "guarded:", sum(c < a for a, _, c in results))


if __name__ == "__main__":
    main()
