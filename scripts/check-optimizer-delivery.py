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


def exact(jobs, setup, caps):
    """Minimize late count and then minutes under the per-order ceilings.

    For fixed machine choices and machine orders the earliest feasible starts
    dominate any added idle time. Enumerate all topological interleavings of
    the two-step chains, appending an operation to its chosen machine. Every
    feasible order has at least one such interleaving. The only pruning bound
    is the shipment ceiling with remaining processing and zero future setup.
    """
    ready = [job[0] for job in jobs]
    due = [job[1] for job in jobs]
    free, family = [0] * 3, [None] * 3
    step = [0] * 4
    best = sum(t > 0 for t in caps), sum(caps)  # feasible reference plan

    def visit(left):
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
            for m in lanes:
                old = ready[i], free[m], family[m]
                start = max(ready[i], free[m])
                duration = work + setup.get((m, family[m], code), 0)
                a, b = STOPS[m]
                if start < b and start + duration > a:
                    start = b
                end = start + duration
                if end + remaining > due[i] + caps[i]:
                    continue
                step[i] += 1
                ready[i] = free[m] = end
                family[m] = code
                visit(left - 1)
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


def audit(core, q, jobs, setup, view):
    base = review["solve"](core, q, "mix", None)
    assert view["schema"] == "aps.optimizer.delivery.v1"
    assert view["current"]["schedule"] == base and not view["truncated"]
    assert view["revision"] == len(q["events"])
    old = review["rank"](base, jobs, base)
    assert review["audit"](view["current"], jobs, setup) == old[:2]
    caps = delays(base, jobs)
    assert view["limits"] == {f"J{i}": n for i, n in enumerate(caps)}
    assert not view["current_violations"]
    expected = expected_trials(base, jobs, view["allow_starts"])
    assert len(view["trials"]) == view["tried"] == len(expected)
    machine_only = old
    best = (old, 0)
    winner = None
    for index, trial in enumerate(view["trials"]):
        edits = trial["overrides"]
        timing = trial["kind"] in ("defer", "defer_here")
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
        score = review["rank"](rows, jobs, base)
        assert trial["score"] == dict(unknown=0, blocked=0, late=score[0],
                                      minutes=score[1], changed=score[2], setup=score[3])
        violations = [dict(id=f"J{i}", minutes=t, limit=caps[i])
                      for i, t in enumerate(delays(rows, jobs)) if t > caps[i]]
        assert violations == trial["violations"]
        if not violations and not timing:
            machine_only = min(machine_only, score)
        if not violations and (score, len(edits)) < best:
            best, winner = (score, len(edits)), (trial, rows)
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
    optimum = exact(jobs, setup, caps)
    assert optimum <= best[0][:2] <= machine_only[:2] <= old[:2]
    return old[:2], machine_only[:2], best[0][:2], optimum


def main():
    if not __debug__:
        raise SystemExit("Assertions must be enabled")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("preview", type=Path)
    parser.add_argument("core", type=Path)
    parser.add_argument("--start", type=int, default=0)
    parser.add_argument("--count", type=int, default=40)
    parser.add_argument("--resequence", action="store_true")
    args = parser.parse_args()
    if args.start < 0 or args.count < 1:
        parser.error("Use a nonnegative start and a positive count")
    results, schedules = [], 0
    with TemporaryDirectory() as folder:
        path = Path(folder) / "trial.json"
        for i in range(args.start, args.start + args.count):
            q, jobs, setup = review["fixture"](i)
            path.write_text(json.dumps(q), encoding="utf-8")
            flags = ["--resequence"] if args.resequence else []
            x = json.loads(subprocess.check_output([args.preview, path, "32", "--protect", *flags]))
            assert x["allow_starts"] == args.resequence
            row = audit(args.core, q, jobs, setup, x)
            results.append(row)
            schedules += x["tried"] + 1
            if row[3] < row[0]:
                print(i, *row, (x["proposal"] or {}).get("kind"), flush=True)
    for label, pairs in zip(("mix", "machines", "protected", "exact"), zip(*results)):
        print(label, "late orders, total minutes:", *map(sum, zip(*pairs)))
    print("cases:", len(results), "replayed schedules:", schedules,
          "improved:", sum(b < a for a, _, b, _ in results),
          "opportunities:", sum(c < a for a, _, _, c in results),
          "below optimum quality:", sum(b != c for _, _, b, c in results))


if __name__ == "__main__":
    main()
