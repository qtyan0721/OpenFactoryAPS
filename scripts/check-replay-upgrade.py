"""Replay synthetic v0.24 workshops and their original issues against two local kernels."""
import argparse
import json
import subprocess
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SEEDS = "blank ready demo line service cutting cutcost mrp delivery dispatch staff workforce".split()
EXAMPLES = ("cutting-cost cutting-stock cutting delivery-delay delivery dispatch furnace import line "
            "mrp repair replan service shifts staff wire workforce").split()


def cases(examples):
    for seed in SEEDS:
        for method in ("base", "ga", "sa", "mix"):
            yield f"{seed}/{method}", dict(schema="aps.workshop.v1", seed=seed, method=method, events=[])
    for name in EXAMPLES:
        yield name + ".json", json.loads((examples / (name + ".json")).read_text(encoding="utf-8"))
    yield "old-issues", json.loads((ROOT / "tests/fixtures/workshop-v024-history.json").read_text(encoding="utf-8"))


def execute(binary, request):
    raw = json.dumps(request, ensure_ascii=False, separators=(",", ":")).encode()
    proc = subprocess.run([str(binary)], input=raw, capture_output=True, timeout=90)
    if proc.returncode == 2:
        return {"rejection": proc.stderr.decode().strip()}
    proc.check_returncode()
    return json.loads(proc.stdout)


def issue(result):
    # Use only the old kernel's rows. Regenerating from the candidate would hide drift.
    fields = ("lane", "family", "setup", "worker", "tool", "team")
    slots = [[r["id"], r["a"], r["b"], {k: r[k] for k in fields if k in r}]
             for r in result["schedule"] if r["status"] == "pending"]
    version = "workshop-12" if result["state"]["runs"] else "workshop-11"
    return dict(type="issue", method=result["method"], snapshot=dict(version=version, slots=slots))


def projection(result):
    if "rejection" in result:
        return result
    # Additional version metadata is allowed. An extra or missing operation or lot is not.
    state = result["state"]
    work = ("id", "order", "revision", "inputs", "outputs", "start", "end", "actual",
            "baseline", "baseline_assignment", "baseline_run", "baseline_lane")
    rows = ("id", "status", "locked", "a", "b", "lane", "tool", "family", "worker", "team", "setup")
    return dict(revision=result["revision"], method=result["method"], issues=state["issues"],
                operations=[[w.get(k) for k in work] for w in state["work"]],
                schedule=[[r.get(k) for k in rows] for r in result["schedule"]],
                lots=state["lots"], history=result["plan_history"],
                workforce_total=(result.get("workforce") or {}).get("total"))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("reference", type=Path, help="v0.24.1 schedule-core executable")
    parser.add_argument("candidate", type=Path, help="candidate schedule-core executable")
    parser.add_argument("--examples", type=Path, default=ROOT / "examples", help="v0.24.1 examples directory")
    args = parser.parse_args()
    reference, candidate = args.reference.resolve(), args.candidate.resolve()
    stats = Counter()

    def compare(name, data, original):
        expected = projection(original)
        actual = projection(execute(candidate, data))
        if expected != actual:
            keys = sorted(k for k in expected.keys() | actual.keys()
                          if k not in actual or k not in expected or expected[k] != actual[k])
            print(name, "changed", ", ".join(keys), actual.get("rejection", ""))
            stats["differences"] += 1

    for name, data in cases(args.examples):
        data["recorded"] = len(data["events"])
        original = execute(reference, data)
        if "rejection" in original:
            raise ValueError(f"{name} rejected by reference: {original['rejection']}")
        stats["replays"] += 1
        compare(name, data, original)
        command = issue(original)
        if command["snapshot"]["slots"]:
            recorded = dict(data, events=[*data["events"], command], recorded=data["recorded"] + 1)
            accepted = execute(reference, recorded)
            if "rejection" in accepted and "未割付" not in accepted["rejection"]:
                raise ValueError(f"{name} unexpected reference issue error: {accepted['rejection']}")
            stats["blocked" if "rejection" in accepted else "issues"] += 1
            compare(name + "/issue", recorded, accepted)
    print(dict(stats), "differences", stats["differences"])
    return int(bool(stats["differences"]))


if __name__ == "__main__":
    raise SystemExit(main())
