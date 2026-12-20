"""Independent, exhaustive small-instance oracle for economic cutting.

For the four labelled pieces and four reels in the fixture, enumerate all
assignments of pieces to reels, sequences of reels, and cutter choices. No
other work, calendar, or coordinate correction occurs in these instances.
"""
from itertools import product, permutations
import json
from pathlib import Path
import os
import subprocess

ROOT = Path(__file__).resolve().parents[1]
CLI = ROOT / "target" / "release" / ("schedule-core.exe" if os.name == "nt" else "schedule-core")
STOCK = json.loads((ROOT / "examples" / "cutting-stock.json").read_bytes())
SIZES = {e["lot"]: e["material"]["qty"] for e in STOCK["events"] if e["type"] == "receive"}
INPUT = ROOT / "examples" / "cutting-cost.json"


def quote(q, materials, orders, machines, route):
    """Cost reconstructed from physical lengths, without any Rust KPIs."""
    rates = q["costing"]
    clocks = {m: 0 for m in machines}
    ready = {ticket: 0 for ticket in orders}
    material = kept = lost = charge = 0
    for lot, lane in route:
        tickets = materials[lot]
        used = sum(orders[t]["length"] for t in tickets)
        n = len(tickets) - 1 + int(bool(q["trim"]))
        available = SIZES[lot] - q["trim"] - used - n * q["kerf"]
        if available < 0 or 0 < available <= q["kerf"]:
            return None
        if available:
            n += 1
            available -= q["kerf"]
        tail = available if available >= q["min_keep"] else 0
        material += SIZES[lot]
        kept += tail
        lost += SIZES[lot] - used - tail
        m = machines[lane]
        elapsed = m["setup"] + m["per_cut"] * n
        if elapsed > 720:
            return None
        charge += elapsed * m["per_min"] * 1000
        clocks[lane] += elapsed
        for ticket in tickets:
            ready[ticket] = max(ready[ticket], clocks[lane])
    late = {k: max(0, ready[k] - o["due"]) for k, o in orders.items()}
    delay = sum(late.values())
    if rates["on_time_only"] and delay:
        return None
    penalty = sum(n * rates["order_rates"].get(k, rates["late_per_min"]) * 1000 for k, n in late.items())
    total = (material * rates["material_per_m"] - kept * rates["material_per_m"] *
             rates["remnant_percent"] // 100 + lost * rates["disposal_per_m"] + charge + penalty)
    return total, delay, lost, sum(n > 0 for n in late.values()), max(clocks.values()), material, len(route)


def ranks(cost, primary):
    total, delay, lost, late, end, material, reels = cost
    scores = {"economy": cost, "material": (lost, delay, total, late, end, material, reels),
              "delivery": (delay, late, lost, total, end, material, reels)}
    if primary:
        scores["primary"] = cost
    return scores


def exhaustive(q):
    r = q["costing"]
    machines = {q["lane"]: {**q, "per_min": r["primary_per_min"]}}
    machines.update({m["lane"]: m for m in r["others"]})
    orders = {o["ticket"]: o for o in q["orders"]}
    pieces = [k for k, order in orders.items() for _ in range(order["qty"])]
    lots = [s["lot"] for s in q["stock"]]
    best = {}
    checked = 0
    for placement in product(lots, repeat=len(pieces)):
        materials = {}
        for lot, ticket in zip(placement, pieces):
            materials.setdefault(lot, []).append(ticket)
        for seq in permutations(materials):
            for lanes in product(machines, repeat=len(seq)):
                cost = quote(q, materials, orders, machines, list(zip(seq, lanes)))
                if cost is None:
                    continue
                checked += 1
                primary = all(lane == q["lane"] for lane in lanes)
                for goal, score in ranks(cost, primary).items():
                    best[goal] = min(best.get(goal, score), score)
    return checked, best


def verify(how, **changes):
    request = json.loads(INPUT.read_bytes())
    q = request["cut_preview"]
    q["costing"].update(changes)
    n, expected = exhaustive(q)
    actual = {}
    result = json.loads(subprocess.check_output([CLI], input=json.dumps(request).encode()))
    for t in result["cutting"]["choices"]:
        c = t["cost"]
        scores = ranks((t["plan"]["estimate"]["total"], c["delay"], c["loss"], c["late"],
                        c["end"], c["input"], c["reels"]), all(j["lane"] == q["lane"] for j in t["instructions"]))
        for goal in t["goals"]:
            actual[goal] = scores[goal]
    assert actual == expected, (how, actual, expected)
    print(how, n, "feasible labelled schedules, best cost", expected["economy"][0] / 1000, "yen")


if __name__ == "__main__":
    verify("standard")
    verify("deadline", on_time_only=True)
    verify("discarded remainder", remnant_percent=0)
    verify("full credit", remnant_percent=100)
    verify("zero late fee", order_rates={}, late_per_min=0)
    verify("high late fee", order_rates={"A-101": 8000, "B-102": 800, "C-103": 250})
    verify("different cutter", others=[dict(lane=8, per_cut=1, setup=17, per_min=11)])
