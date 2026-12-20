"""Reproduce the independent CLI error tests on synthetic cutting stock."""
from copy import deepcopy
import json
import os
from pathlib import Path
import random
import subprocess

ROOT = Path(__file__).resolve().parents[1]
CLI = ROOT / "target" / "release" / ("schedule-core.exe" if os.name == "nt" else "schedule-core")
SAMPLE = json.loads((ROOT / "examples" / "cutting.json").read_bytes())
QUERY = SAMPLE.pop("cut_preview")


def run(query=None, events=(), method="base", *, reject=False):
    request = dict(SAMPLE, method=method, events=events)
    if query is not None:
        request["cut_preview"] = query
    result = subprocess.run([CLI], input=json.dumps(request).encode(), capture_output=True, timeout=30)
    if reject:
        assert result.returncode == 2 and not result.stdout, request
        assert result.stderr and b"panic" not in result.stderr.lower(), request
        return None
    assert result.returncode == 0, (request, result.stderr.decode())
    return json.loads(result.stdout)


def replace(base, path, value):
    changed = deepcopy(base)
    node = changed
    for key in path[:-1]:
        node = node[key]
    node[path[-1]] = value
    return changed


def invalid_cases(cut, start, finish):
    stock, orders = QUERY["stock"], QUERY["orders"]
    fields = {
        "id": ["", "a", "X" * 21, "_XX"], "item": ["", "C"], "cores": [0, 2, 17],
        "lane": [100], "kerf": [-1, 1.5, 10**9 + 1], "trim": [-1, 10**9 + 1],
        "min_keep": [0, 10**9 + 1], "setup": [0, 721], "per_cut": [0, 721],
        "mm_per_minute": [0, 10001], "other": [0], "orders": [[], orders * 6, orders * 2],
        "stock": [[], stock * 7, stock * 2, [dict(lot="NO", offset=0)], [dict(lot="R-01", offset=4)]],
    }
    for field, values in fields.items():
        for value in values:
            yield dict(QUERY, **{field: value}), []
    order_fields = {
        "qty": [0, 37, 2**64 - 1], "ticket": ["", "a", "B-102", "A" * 33],
        "length": [0, -1, 2241, 10**9 + 1], "due": [0, 44641],
    }
    for field, values in order_fields.items():
        for value in values:
            yield replace(QUERY, ["orders", 0, field], value), []
    changes = [
        (["groups"], []), (["groups", 0, "stock"], 0), (["groups", 0, "stock"], 4),
        (["groups", 0, "parts"], []), (["groups", 1, "parts"], [1, 2]),
        (["groups", 1, "parts"], [2, 2, 2]), (["groups", 0, "parts"], [3]),
        (["groups", 0, "parts"], [2**64 - 1]), (["groups", 0, "parts"], [0] * 15),
        (["slots", 0, 1], 17), (["slots", 1, 2], 1), (["slots"], []), (["method"], "XX"),
        (["query", "stock", 0, "offset"], 1), (["query", "orders", 1, "length"], 2000),
        (["query", "setup"], 100), (["cost"], {}),
    ]
    for path, value in changes:
        yield None, [replace(cut, ["plan", *path], value)]
    for event in [
        cut, dict(type="cancel", id="NEST1-01"),
        dict(type="revise", id="NEST1-01", revision=1, inputs=["R-04"], due=33),
        dict(type="cancel_cuts", id="MISSING"), dict(start, offsets={"R-04": 2}),
    ]:
        yield None, [cut, event]
    for event in [
        start, dict(finish, at=0),
        replace(finish, ["counts", 0], dict(good=20, scrap=0, hold=0)),
        replace(finish, ["counts", 1], dict(good=5, scrap=595, hold=0)),
    ]:
        yield None, [cut, start, event]
    yield dict(QUERY, id="Y", orders=[dict(ticket="D", length=60, due=30, qty=1)]), [cut]


def one(length, qty=1, due=16, **changes):
    order = dict(ticket="A", length=length, qty=qty, due=due)
    return {**QUERY, "stock": QUERY["stock"][-1:], "orders": [order], "trim": 0, **changes}


def boundaries(plan):
    cut = dict(type="cut_plan", plan=plan)
    start = dict(type="start", id="NEST1-01", at=0, offsets={"R-04": 0})
    finish = dict(type="finish", id="NEST1-01", at=16, counts=[
        dict(good=0, hold=0, scrap=20), dict(good=0, hold=600, scrap=0),
        dict(good=330, hold=0, scrap=0),
    ])
    release = dict(type="disposition", lot="NEST1-01-2", at=90, good=600, scrap=0, reason="再検査")
    cases = list(invalid_cases(cut, start, finish))
    for query, events in cases:
        run(query, events, reject=True)
    after = run(events=[cut, dict(type="cancel_cuts", id="NEST1")])["state"]
    assert not after["work"] and all(lot["reserved"] == 0 for lot in after["lots"].values())
    after = run(events=[cut, start, finish, release])["state"]
    assert after["lots"]["NEST1-01-2"]["released"] == [[90, 600]]
    fits = [961, 960, 959, 955, 954, 856, 855, 854]
    for length in fits:
        result = run(one(length), reject=length in (961, 959, 955))
        if result:
            cost = result["cutting"]["choices"][0]["cost"]
            assert cost["short"] == (955 - length if length in (954, 856) else 0)
            assert cost["remnant"] == (955 - length if length <= 855 else 0)
    all_reels = one(1, 36, stock=QUERY["stock"])
    overflow = deepcopy(all_reels)
    overflow["orders"].append(dict(ticket="B", length=1, qty=1, due=60))
    limits = [
        (one(900, setup=715), True), (one(900, setup=716), False),
        (one(1, 14), True), (one(1, 15), False), (one(960, due=44640), True),
        (all_reels, True), (overflow, False),
    ]
    for query, valid in limits:
        run(query, reject=not valid)
    return len(cases) + 2 + len(fits) + len(limits)


def verify(query, choices):
    assert choices
    for choice in choices:
        cost, jobs = choice["cost"], choice["instructions"]
        assert len({job["lot"] for job in jobs}) == len(jobs)
        for job in jobs:
            assert job["input"] == sum(p["length"] for p in job["pieces"]) + query["kerf"] * job["cuts"]
            assert job["end"] - job["start"] == query["setup"] + job["cuts"] * query["per_cut"]
            assert job["cuts"] == len(job["pieces"]) - 1
        ready, late = [], []
        for order in query["orders"]:
            ends = [job["end"] for job in jobs for p in job["pieces"] if p["ticket"] == order["ticket"]]
            assert len(ends) == order["qty"]
            ready.append(max(ends))
            late.append(max(0, max(ends) - order["due"]))
        assert ready == choice["ready"]
        assert cost["late"] == sum(t > 0 for t in late) and cost["delay"] == sum(late)
        assert cost["product"] == sum(o["length"] * o["qty"] for o in query["orders"])
        assert cost["input"] == cost["product"] + cost["loss"] + cost["remnant"]
        assert cost["loss"] == cost["kerf"] + cost["short"] + cost["trim"]
        assert cost["score"] == cost["loss"] + query["mm_per_minute"] * sum(late)
    return len(choices)


if __name__ == "__main__":
    rng = random.Random(661)
    checked = 0
    for method in ("base", "ga", "sa", "mix"):
        results = run(QUERY, method=method)["cutting"]["choices"]
        checked += verify(QUERY, results)
        if method == "base":
            print("Boundary and error checks:", boundaries(results[0]["plan"]))
    for _ in range(60):
        sample = dict(QUERY, trim=rng.randint(0, 30), min_keep=rng.randint(1, 150),
                      kerf=rng.randint(0, 15), orders=[
                          dict(ticket=f"A{n}", qty=rng.randint(1, 2), length=rng.randint(1, 300),
                               due=rng.randint(1, 80)) for n in range(rng.randint(1, 4))
                      ])
        checked += verify(sample, run(sample)["cutting"]["choices"])
    print("Verified proposals from four methods and 60 deterministic cases:", checked)
