"""Audit the opt-in delivery search against normal replay and a tiny exact solver.

Run with optimizer_preview and schedule-core from the same build. The exact
model is specific to these four independent two-step orders, not to APS in
general. All files and input records are synthetic.
"""
import argparse
import itertools
import json
import runpy
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

review = runpy.run_path(str(Path(__file__).with_name("check-optimizer.py")))
STOPS = review["STOPS"]


# The optional resource fixture requires exactly one named person and/or
# one shared tool for the entire operation, including setup.
WORKER = {0, 3, 4, 7}
TOOL = {1, 2, 4, 7}
ABSENCE = (50, 65)


def add_resources(q):
    rules = q["events"][2]["rules"]
    rules["workers"] = [dict(id="W", skills=["Q"], absences=[ABSENCE])]
    processes = {r["code"]: r for r in rules["processes"]}
    for i in sorted(WORKER | TOOL):
        code = f"P{i//2}{i%2}"
        process = processes.setdefault(code, dict(code=code))
        if i in WORKER:
            process["skill"] = "Q"
        if i in TOOL:
            process["tool"] = "T"
    rules["processes"] = list(processes.values())


def check_resources(rows):
    for field, indices, name in (("worker", WORKER, "W"), ("tool", TOOL, "T")):
        slots = []
        for i, r in enumerate(rows):
            assert r.get(field) == (name if i in indices else None)
            if i in indices:
                slots.append((r["a"], r["b"]))
        if field == "worker":
            slots.append(ABSENCE)
        slots.sort()
        assert all(b <= c for (_, b), (c, _) in zip(slots, slots[1:]))


def exact(jobs, setup, caps, resources=False):
    """Minimize late count and then minutes under the per-order ceilings.

    For fixed machine choices and machine orders the earliest feasible starts
    dominate any added idle time. Enumerate all topological interleavings of
    the two-step chains, appending an operation to its machine and any
    shared resources. Every
    feasible order has at least one such interleaving. The only pruning bound
    is the shipment ceiling with remaining processing and zero future setup.
    """
    ready = [job[0] for job in jobs]
    due = [job[1] for job in jobs]
    free, family = [0] * 3, [None] * 3
    step = [0] * 4
    best = sum(t > 0 for t in caps), sum(caps)  # feasible reference plan

    def visit(left, person=0, tool=0):
        nonlocal best
        if not left:
            delays = [max(0, t - d) for t, d in zip(ready, due)]
            best = min(best, (sum(t > 0 for t in delays), sum(delays)))
            return
        for i, n in enumerate(step):
            if n == 2:
                continue
            operations = jobs[i][2]
            work, lanes = operations[n]
            remaining = operations[1][0] if n == 0 else 0
            code = 2 * i + n
            staff = resources and code in WORKER
            jig = resources and code in TOOL
            release = max(ready[i], person if staff else 0, tool if jig else 0)
            for m in lanes:
                old = ready[i], free[m], family[m]
                start = max(release, free[m])
                duration = work + setup.get((m, family[m], code), 0)
                closures = sorted((STOPS[m], ABSENCE)) if staff else [STOPS[m]]
                for a, b in closures:
                    if start < b and start + duration > a:
                        start = b
                end = start + duration
                if end + remaining > due[i] + caps[i]:
                    continue
                step[i] += 1
                ready[i] = free[m] = end
                family[m] = code
                visit(left - 1, end if staff else person, end if jig else tool)
                ready[i], free[m], family[m] = old
                step[i] -= 1

    visit(8)
    return best


def delays(rows, jobs):
    return [max(0, rows[2 * i + 1]["b"] - job[1]) for i, job in enumerate(jobs)]


def expected_trials(base, jobs, resequence):
    """Derive the complete set without using the optimizer's enumeration."""
    moves = []
    expected = {("base", ())}
    for row, job in zip(base[::2], jobs):
        lane, = set(job[2][0][1]) - {row["lane"]}
        change = row["id"], lane
        moves.append(change)
        expected.add(("single", (change,)))
        keep = tuple((r["id"], lane) for r in base[::2] if r["lane"] == lane)
        if keep:
            expected.add(("retain", tuple(sorted((change, *keep)))))
    expected.update(("pair", tuple(sorted(p))) for p in itertools.combinations(moves, 2))
    if not resequence:
        return expected
    for lane, (stop, resume) in enumerate(STOPS):
        line = sorted((r["a"], i, r["b"]) for i, r in enumerate(base) if r["lane"] == lane)
        for pos, (a, i, b) in enumerate(line[:-1]):
            _, j, _ = line[pos + 1]
            if i // 2 == j // 2:
                continue
            release, _, ops = jobs[j // 2]
            duration = ops[j % 2][0]
            predecessor = base[j - 1]["b"] if j % 2 else release
            start = max(predecessor, line[pos - 1][2] if pos else 0)
            if start < resume and start + duration > stop:
                start = resume
            earliest = min(b, start + duration)
            if a < earliest:
                expected.add(("defer", ((base[i]["id"], None, earliest),)))
                if i % 2 == 0:
                    expected.add(("defer_here", ((base[i]["id"], lane, earliest),)))
    return expected


def audit(core, q, jobs, setup, view, resources=False):
    base = review["solve"](core, q, "mix", None)
    if resources:
        check_resources(base)
    assert view["schema"] == "aps.optimizer.delivery.v1"
    assert view["current"]["schedule"] == base and not view["truncated"]
    assert view["revision"] == len(q["events"])
    old = review["rank"](base, jobs, base)
    assert review["audit"](view["current"], jobs, setup) == old[:2]
    caps = delays(base, jobs)
    assert view["limits"] == {f"J{i}": n for i, n in enumerate(caps)}
    assert not view["current_violations"]
    expected = expected_trials(base, jobs, view["allow_starts"])
    block = view.get("block")
    if block:
        assert block["version"] == "setup-block-v1"
        assert 0 <= block["visited"] <= block["budget"] == 60000
        assert not block["capped"] and block["candidates"] <= 6
        assert block["jobs"] == ([r["id"] for r in base] if any(caps) else [])
    assert len(view["trials"]) == view["tried"] == len(expected) + (block or {}).get("candidates", 0)
    machine_only = adjacent = ordinary = old
    best = (old, False, 0)
    unique = set()
    winner = None
    for index, trial in enumerate(view["trials"]):
        edits = trial["overrides"]
        timing = trial["kind"] in ("defer", "defer_here")
        projected = trial["kind"].startswith("block_")
        priority = trial["kind"] == "block_priority"
        if projected:
            assert block and edits and index < block["candidates"]
            assert trial["kind"] in ("block_start", "block_lane", "block_joint", "block_hold",
                                     "block_full", "block_priority")
            ids = [e["id"] for e in edits]
            assert len(set(ids)) == len(ids) and set(ids) <= set(block["jobs"])
            assert priority == any("urgent" in e for e in edits)
            assert not priority or block["allow_priority"]
            for e in edits:
                assert set(e) <= {"id", "lane", "earliest", "urgent"} and len(e) > 1
                assert "urgent" not in e or e["urgent"] is True
                assert "earliest" not in e or 0 < e["earliest"] < 31 * 1440
                if "lane" in e:
                    i = block["jobs"].index(e["id"])
                    assert i % 2 == 0 and e["lane"] in jobs[i//2][2][0][1]
            signature = json.dumps(edits, sort_keys=True)
            assert signature not in unique
            unique.add(signature)
        else:
            if timing:
                key = tuple((e["id"], e.get("lane"), e["earliest"]) for e in edits)
            else:
                key = tuple(sorted((e["id"], e["lane"]) for e in edits))
            expected.remove((trial["kind"], key))
        assert index == trial["trial"] and "error" not in trial
        assert trial["method"] == ("mix" if edits else "base")
        # Use an extra ordinary event, not the trial engine or rewritten history.
        case = dict(q, method=trial["method"])
        if edits:
            event = dict(type="rules", rules=dict(q["events"][2]["rules"], overrides=edits))
            case["events"] = q["events"] + [event]
        v = json.loads(subprocess.check_output([core], input=json.dumps(case).encode()))
        assert v["valid_forecasts"]
        rows = v["schedule"]
        if resources:
            check_resources(rows)
        score = review["rank"](rows, jobs, base)
        assert trial["score"] == dict(unknown=0, blocked=0, late=score[0],
                                      minutes=score[1], changed=score[2], setup=score[3])
        violations = [dict(id=f"J{i}", minutes=t, limit=caps[i])
                      for i, t in enumerate(delays(rows, jobs)) if t > caps[i]]
        assert violations == trial["violations"]
        if not violations:
            if not projected and not timing:
                machine_only = min(machine_only, score)
            if not projected:
                adjacent = min(adjacent, score)
            if not priority:
                ordinary = min(ordinary, score)
            if (score, priority, len(edits)) < best:
                best, winner = (score, priority, len(edits)), (trial, rows)
    assert not expected
    plan = view["proposal"]
    if not winner:
        assert plan is None
    else:
        trial, rows = winner
        assert plan["schedule"] == rows
        for key in ("trial", "kind", "method", "overrides", "score"):
            assert plan[key] == trial[key]
        assert review["audit"](plan, jobs, setup) == best[0][:2]
        assert plan["changed_jobs"] == [a["id"] for a, b in zip(base, rows) if a != b]
        assert plan["affected_orders"] == [
            dict(id=k, before=v, after=plan["orders"][k])
            for k, v in view["current"]["orders"].items() if v != plan["orders"][k]]
    optimum = exact(jobs, setup, caps, resources)
    assert optimum <= best[0][:2] <= ordinary[:2] <= adjacent[:2] <= machine_only[:2] <= old[:2]
    if block:
        return old[:2], machine_only[:2], adjacent[:2], ordinary[:2], best[0][:2], optimum
    return old[:2], machine_only[:2], best[0][:2], optimum


def main():
    if not __debug__:
        raise SystemExit("Assertions must be enabled")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("preview", type=Path)
    parser.add_argument("core", type=Path)
    parser.add_argument("--start", type=int, default=0)
    parser.add_argument("--count", type=int, default=40)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--resequence", action="store_true")
    modes.add_argument("--blocks", action="store_true")
    parser.add_argument("--priority", action="store_true")
    parser.add_argument("--resources", action="store_true")
    args = parser.parse_args()
    if args.start < 0 or args.count < 1:
        parser.error("Use a nonnegative start and a positive count")
    if args.priority and not args.blocks:
        parser.error("--priority requires --blocks")
    results, schedules, visits = [], 0, []
    flags = ["--protect"] + (["--resequence"] if args.resequence else [])
    if args.blocks:
        flags = ["--blocks"] + (["--priority"] if args.priority else [])
    with TemporaryDirectory() as folder:
        path = Path(folder) / "trial.json"
        for i in range(args.start, args.start + args.count):
            q, jobs, setup = review["fixture"](i)
            if args.resources:
                add_resources(q)
            path.write_text(json.dumps(q), encoding="utf-8")
            x = json.loads(subprocess.check_output([args.preview, path, "32", *flags]))
            assert x["allow_starts"] == (args.resequence or args.blocks)
            assert ("block" in x) == args.blocks
            if args.blocks:
                assert x["block"]["allow_priority"] == args.priority
                visits.append(x["block"]["visited"])
            row = audit(args.core, q, jobs, setup, x, args.resources)
            results.append(row)
            schedules += x["tried"] + 1
            if row[-1] < row[0]:
                print(i, *row, (x["proposal"] or {}).get("kind"),
                      "miss" if row[-2] != row[-1] else "matched", flush=True)
    labels = ["mix", "machines", "protected", "exact"]
    if args.blocks:
        labels[2:3] = ["adjacent", "blocks", "protected"]
        print("maximum placements tried:", max(visits))
    for label, pairs in zip(labels, zip(*results)):
        print(label, "late orders, total minutes:", *map(sum, zip(*pairs)),
              "improved:", sum(p < row[0] for p, row in zip(pairs, results)))
    print("cases:", len(results), "replayed schedules:", schedules,
          "improved:", sum(r[-2] < r[0] for r in results),
          "opportunities:", sum(r[-1] < r[0] for r in results),
          "below optimum quality:", sum(r[-2] != r[-1] for r in results))



if __name__ == "__main__":
    main()
