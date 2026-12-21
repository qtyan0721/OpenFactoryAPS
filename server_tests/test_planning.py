"""Integration tests use a fresh schema per test and a dedicated test database."""
import json
import os
import secrets
import threading
import unittest
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import psycopg
from fastapi.testclient import TestClient
from psycopg import sql
from psycopg.conninfo import make_conninfo

from server.api import create_app, user_list
from server.core import execute

FACTORY = "/api/v1/boards/factory"
TINY = "/api/v1/boards/tiny"
INPUT = dict(revision=1, mode="mix", budget=1200, seed=42, protect_lateness=True)
SHUTDOWN = dict(revision=1, reason="tool change", stops=[dict(m=0, start=30, end=90)])


class PlanningTests(unittest.TestCase):
    def setUp(self):
        self.keys = {name: secrets.token_hex(24) for name in ["planner", "viewer", "publisher", "other", "operator"]}
        users = json.dumps({k: dict(token=v, role="publisher" if k == "other" else k)
                            for k, v in self.keys.items()})
        root = os.environ["APS_TEST_DSN"]
        schema = "aps_test_" + uuid4().hex
        with psycopg.connect(root) as db:
            db.execute(sql.SQL("CREATE SCHEMA {}").format(sql.Identifier(schema)))

        def cleanup():
            with psycopg.connect(root) as db:
                db.execute(sql.SQL("DROP SCHEMA {} CASCADE").format(sql.Identifier(schema)))

        self.addCleanup(cleanup)
        self.dsn = make_conninfo(root, options=f"-c search_path={schema}")
        self.client = self.enterContext(TestClient(create_app(self.dsn, users)))

    def request(self, method, path, data=None, who="publisher"):
        headers = {"Authorization": "Bearer " + self.keys[who]}
        return self.client.request(method, path, json=data, headers=headers)

    def propose(self, case=FACTORY, **changes):
        data = {**INPUT, **changes}
        r = self.request("POST", case + "/proposals", data, "planner")
        self.assertEqual(r.status_code, 201, r.text)
        return r.json()

    def publish(self, prop, revision=1, who="publisher"):
        return self.request("POST", FACTORY + "/publish", dict(
            revision=revision, proposal=prop, reason="accept schedule"), who)

    def test_authorization_and_input(self):
        self.assertEqual(self.client.get(FACTORY).status_code, 401)
        self.assertEqual(self.request("GET", FACTORY, who="viewer").status_code, 200)
        self.assertEqual(self.request("POST", FACTORY + "/proposals", INPUT, "viewer").status_code, 403)
        self.assertEqual(self.request("PUT", FACTORY + "/calendar", SHUTDOWN, "viewer").status_code, 403)
        self.assertEqual(self.publish(self.propose()["proposal"], who="planner").status_code, 403)
        for patch in ({"score": [0]}, {"budget": 999999}, {"mode":"x"}, {"revision": True}):
            self.assertEqual(self.request("POST", FACTORY + "/proposals", {**INPUT, **patch}).status_code, 422)
        with self.assertRaises(RuntimeError):
            user_list("{}")

    def test_replay_and_audit(self):
        p = self.propose()
        self.assertEqual(p["solution"]["score"], [0, 0, 35, 9, 410])
        self.assertEqual(self.publish(p["proposal"]).json()["revision"], 2)
        self.assertEqual(self.publish(p["proposal"]).status_code, 409)
        self.assertEqual(self.publish(p["proposal"], revision=2).status_code, 409)
        self.assertEqual(self.request("GET", FACTORY).json()["published"], p["solution"])
        rows = self.request("GET", FACTORY + "/history").json()
        self.assertEqual([(r["actor"], r["action"], r["revision"]) for r in rows],
                         [("publisher","publish",2)])
        self.assertEqual(self.request("GET", FACTORY + "/proposals/" + p["proposal"]).json()["actor"], "planner")

    def test_calendars_invalidate_and_clear(self):
        p = self.propose()
        self.assertEqual(self.request("PUT", FACTORY + "/calendar", SHUTDOWN).status_code, 200)
        self.assertEqual(self.publish(p["proposal"]).status_code, 409)
        self.assertEqual(self.publish(p["proposal"], revision=2).status_code, 409)
        self.assertEqual(self.request("POST", FACTORY + "/proposals", INPUT).status_code, 409)
        q = self.propose(revision=2)
        for row in q["solution"]["rows"]:
            if row["m"] == 0:
                self.assertTrue(row["b"] <= 30 or row["a"] >= 90)
        self.assertEqual(self.publish(q["proposal"], revision=2).status_code, 200)
        self.assertEqual(self.request("PUT", FACTORY + "/calendar",
                                      dict(revision=3, reason="restore", stops=[])).status_code, 200)
        self.assertIsNone(self.request("GET", FACTORY).json()["published"])
        self.assertEqual(len(self.request("GET", FACTORY + "/history").json()), 3)

    def test_stops_never_move_pin(self):
        for stop in [dict(m=2,start=5,end=10), dict(m=1,start=9,end=9), dict(m=99,start=10,end=20)]:
            r = self.request("PUT", FACTORY + "/calendar", {**SHUTDOWN, "stops":[stop]})
            self.assertEqual(r.status_code,422)
        self.assertEqual(self.request("GET", FACTORY).json()["revision"], 1)

    def test_parallel_publication(self):
        ids = [self.propose(mode=m)["proposal"] for m in ("ga", "sa")]
        barrier = threading.Barrier(2, timeout=10)
        def race(pair):
            barrier.wait()
            return self.publish(pair[0], who=pair[1]).status_code
        with ThreadPoolExecutor(max_workers=2) as pool:
            statuses = list(pool.map(race, zip(ids, ("publisher", "other"))))
        self.assertEqual(sorted(statuses), [200, 409])
        self.assertEqual(len(self.request("GET", FACTORY + "/history").json()), 1)
        self.assertEqual(self.request("GET", FACTORY).json()["revision"], 2)

    def test_cross_board_and_tamper(self):
        record = self.propose(TINY, mode="exact")
        self.assertEqual(self.publish(record["proposal"]).status_code, 404)
        key = self.propose()["proposal"]
        with psycopg.connect(self.dsn) as db:
            db.execute("UPDATE aps_proposal SET solution='{}' WHERE id=%s", (key,))
        self.assertEqual(self.publish(key).status_code,409)
        self.assertEqual(self.request("GET", FACTORY + "/history").json(), [])

    def test_transaction_rolls_back_if_history_fails(self):
        key = self.propose()["proposal"]
        with psycopg.connect(self.dsn) as db:
            db.execute("ALTER TABLE aps_history ADD CHECK (revision<2)")
        self.assertEqual(self.publish(key).status_code,503)
        board = self.request("GET", FACTORY).json()
        self.assertEqual(board["revision"],1)
        self.assertIsNone(board["published"])




class WorkshopTests(unittest.TestCase):
    setUp = PlanningTests.setUp
    request = PlanningTests.request
    url = "/api/v1/workshops/demo"

    def send(self, action, rev=0, who="operator", key=None):
        return self.request("POST", self.url + "/commands",
                            dict(revision=rev, request_id=key or str(uuid4()), command=action), who)

    def test_master_review_requires_an_independent_publisher_and_valid_revision(self):
        self.url = "/api/v1/workshops/blank"
        draft = dict(type="master_draft", id="C1", reason="新規登録",
                     package=dict(catalog=dict(items=[dict(code="X", name="試験品", unit="個")])))
        submit = dict(type="master_submit", id="C1")
        approve = dict(type="master_review", id="C1", approve=True, reason="確認済み")
        for who in ["operator", "viewer"]:
            self.assertEqual(self.send(draft, 0, who).status_code, 403)
        self.assertEqual(self.send(draft, 0, "publisher").status_code, 200)
        self.assertEqual(self.send(approve, 1, "other").status_code, 422)
        before = self.send(submit, 1, "planner").json()
        self.assertNotIn("X", before["state"]["catalog"]["items"])
        for who in ["operator", "viewer", "publisher", "planner"]:
            self.assertEqual(self.send(approve, 2, who).status_code, 403)
        self.assertEqual(self.send(approve, 1, "other").status_code, 409)
        key = str(uuid4())
        for _ in range(2):
            result = self.send(approve, 2, "other", key).json()
            self.assertEqual(result["revision"], 3)
            self.assertIn("X", result["state"]["catalog"]["items"])
            self.assertEqual(result["journal"][-1]["actor"], "other")
        self.assertEqual(self.send(approve, 3, "other").status_code, 422)
        self.assertEqual(self.request("GET", "/api/v1/workshops/lifecycle").status_code, 200)

    def test_approved_calendar_blocks_plan_overwrite_but_allows_overrides(self):
        self.url = "/api/v1/workshops/lifecycle"
        draft = dict(type="master_draft", id="SH1", reason="勤務帯変更",
                     package=dict(calendars=[dict(machine="MC06", shifts=[[60, 540]])]))
        self.assertEqual(self.send(draft, 0, "planner").status_code, 200)
        self.assertEqual(self.send(dict(type="master_submit", id="SH1"), 1, "publisher").status_code, 200)
        event = dict(type="master_review", id="SH1", approve=True, reason="時間確認")
        self.assertEqual(self.send(event, 2, "publisher").status_code, 403)
        accepted = self.send(event, 2, "other")
        self.assertEqual(accepted.status_code, 200, accepted.text[:200])
        rules = accepted.json()["state"]["rules"]
        self.assertEqual(rules["shifts"], [dict(lane=5, start=60, end=540)])
        for key in ("shifts", "workers", "processes"):
            cmd = dict(type="rules", rules={**rules, key: []})
            self.assertEqual(self.send(cmd, 3, "planner").status_code, 422)
        saved = self.send(dict(type="rules", rules={**rules, "freeze": 30}), 3, "planner")
        self.assertEqual(saved.status_code, 200, saved.text[:200])
        self.assertEqual(saved.json()["revision"], 4)
        self.assertEqual(saved.json()["state"]["rules"]["shifts"], rules["shifts"])

    def test_versioned_conditions_are_atomic_and_retain_issued_bom(self):
        self.url = "/api/v1/workshops/revisions"
        original = self.request("GET", self.url, who="viewer").json()
        rules = original["state"]["rules"]
        row = next(p for p in rules["processes"] if p.get("revision") == 2)
        row["revision"] = 3
        cmd = dict(type="rules", rules=rules)
        self.assertEqual(self.send(cmd, who="planner").status_code, 422)
        row.update(revision=2, skill="QA", tool="J3")
        rules["processes"][0].update(skill="S2", tool="REPLACED")
        self.assertEqual(self.send(cmd, who="operator").status_code, 403)
        self.assertEqual(self.send(cmd, who="planner").json()["revision"], 1)
        self.assertEqual(self.send(cmd, who="planner").status_code, 409)
        new = self.request("GET", self.url, who="viewer").json()
        self.assertEqual(original["state"]["catalog"], new["state"]["catalog"])
        schedule = {r["id"]: r for r in new["schedule"]}
        self.assertEqual(schedule["OLD-1-A"]["worker"], "A")
        self.assertEqual(schedule["NEW-1-A"]["worker"], "C")
        self.assertEqual(schedule["OLD-1-A"]["tool"], "J1")
        self.assertEqual(new["state"]["catalog"]["issued_conditions"]["NEW"]["A"]["requirement"]["tool"], "J2")

    def test_workforce_crew_is_verified_on_start_and_replayed(self):
        self.url = "/api/v1/workshops/workforce"
        original = self.request("GET", self.url, who="viewer").json()
        self.assertEqual(original["workforce"]["total"], 41124)
        rules = original["state"]["rules"]
        rules["labor"]["support"] = False
        edit = dict(type="rules", rules=rules)
        self.assertEqual(self.send(edit, who="operator").status_code, 403)
        updated = self.send(edit, who="planner").json()
        self.assertEqual(updated["workforce"]["support_minutes"], 0)
        self.assertEqual(self.send(edit, who="planner").status_code, 409)
        row = next(s for s in updated["schedule"] if s["id"] == "E1")
        assigned = {k: row[k] for k in ("lane", "tool", "worker", "family", "setup", "team")}
        start = dict(type="start", id="E1", at=0, method="base", assigned=assigned)
        self.assertEqual(self.send(start, 1, "viewer").status_code, 403)
        self.assertEqual(self.send(start, 1, "planner").status_code, 403)
        duty = assigned["team"]["duties"][-1]
        duty["a"] -= 1
        self.assertEqual(self.send(start, 1).status_code, 422)
        duty["a"] += 1
        key = str(uuid4())
        committed = self.send(start, 1, key=key)
        self.assertEqual(committed.status_code, 200, committed.text)
        self.assertEqual(committed.json()["revision"], 2)
        self.assertEqual(self.send(start, 1, key=key).json(), committed.json())
        self.assertEqual(self.request("GET", self.url).json()["schedule"], committed.json()["schedule"])

        # QA02 protects the last duty even if its time window has not started.
        rules["workers"] = [w for w in rules["workers"] if w["id"] != duty["worker"]]
        self.assertEqual(self.send(edit, 2, "planner").status_code, 422)
        self.assertEqual(self.request("GET", self.url).json()["revision"], 2)

    def test_staff_history_is_atomic_role_checked_and_revision_bound(self):
        self.url = "/api/v1/workshops/staff"
        before = self.request("GET", self.url, who="viewer").json()
        rules = before["state"]["rules"]
        rules["overrides"].extend([dict(id="H104-1-A", worker="P01"), dict(id="H104-1-I", earliest=480)])
        cmd = dict(type="rules", rules=rules)
        edit = self.send(cmd, 0, "planner")
        self.assertEqual(edit.status_code, 200, edit.text)
        self.assertNotEqual(edit.json()["schedule"], before["schedule"])
        undo = dict(type="undo_plan", target=1)
        for who in ["viewer", "operator"]:
            self.assertEqual(self.send(undo, 1, who).status_code, 403)
        self.assertEqual(self.send(dict(undo, target=True), 1, "planner").status_code, 422)
        key = str(uuid4())
        restored = self.send(undo, 1, "planner", key).json()
        self.assertEqual(restored["schedule"], before["schedule"])
        self.assertEqual(self.send(undo, 1, "planner", key).json(), restored)
        self.assertEqual(self.send(undo, 1, "planner").status_code, 409)
        self.assertEqual(self.send(undo, 2, "planner").status_code, 422)
        redo = self.send(dict(type="redo_plan", target=1), 2, "planner").json()
        self.assertEqual(redo["schedule"], edit.json()["schedule"])
        self.assertEqual(self.send(dict(type="rules", rules={}), 3, "publisher").status_code, 422)
        self.assertEqual(self.send(dict(type="rules", rules={"workers": rules["workers"]}), 3, "publisher").status_code, 200)
        other = dict(undo, target=4)
        self.assertEqual(self.send(other, 4, "planner").status_code, 403)
        self.assertEqual(self.send(other, 4, "other").json()["schedule"], redo["schedule"])

    def test_dispatch_shared_recovery_and_lane_override(self):
        self.url = "/api/v1/workshops/dispatch"
        def fetch():
            return self.request("GET", self.url, who="viewer").json()
        a = fetch()
        self.assertEqual(a["route_lanes"]["H104-1-A"], [5, 9])
        self.assertEqual(a["delivery"]["orders"]["H104"]["margin"], -25)
        change = dict(type="mrp_rebind", job="H104-1-G", supply="IN-04", lot="R-01")
        self.assertEqual(self.send(change, who="viewer").status_code, 403)
        self.assertEqual(self.send(change, who="planner").status_code, 200)
        b = fetch()
        self.assertEqual(min(o["margin"] for o in b["delivery"]["orders"].values()), 5)
        rules = b["state"]["rules"]
        rules["overrides"].append(dict(id="H104-1-A", lane=9))
        cmd = dict(type="rules", rules=rules)
        self.assertEqual(self.send(cmd, 0, "planner").status_code, 409)
        self.assertEqual(self.send(cmd, 1, "operator").status_code, 403)
        self.assertEqual(self.send(cmd, 1, "planner").status_code, 200)
        c = fetch()
        self.assertEqual(next(r["lane"] for r in c["schedule"] if r["id"] == "H104-1-A"), 9)
        rules["overrides"][-1]["lane"] = 6
        self.assertEqual(self.send(cmd, 2, "planner").status_code, 422)
        self.assertEqual(fetch()["revision"], 2)

    def test_delivery_impact_has_shared_revisions_and_separate_permissions(self):
        self.url = "/api/v1/workshops/delivery"
        edit = dict(type="mrp_reschedule", id="IN-101", at=150)
        terms = dict(type="mrp_delivery", id="H102", customer="B", due=240, shipping=5)
        receipt = dict(type="mrp_receive", id="IN-101", lot="RED-X", qty=1000, at=120)
        new = dict(type="mrp_supply", id="OTHER", item="RED", qty=1000, at=210)
        move = dict(type="mrp_rebind", job="H101-1-G", supply="IN-101", lot="@OTHER")
        advance = dict(type="mrp_time", at=211)
        for cmd in (edit, terms, move, advance):
            for who in ("operator", "viewer"):
                self.assertEqual(self.send(cmd, who=who).status_code, 403)
        key = str(uuid4())
        saved = self.send(edit, 0, "planner", key)
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertEqual(saved.json(), self.send(edit, 0, "planner", key).json())
        self.assertEqual(self.send(receipt, 0).status_code, 409)
        self.assertEqual(self.send(move, 1, "planner").status_code, 422)
        orders = self.request("GET", self.url, who="viewer").json()["delivery"]["orders"]
        self.assertEqual([orders[k]["margin"] for k in ("H101", "H102", "H103")], [-90, -35, 0])
        self.assertEqual(self.send(terms, 1, "planner").json()["delivery"]["orders"]["H102"]["margin"], -25)
        self.assertEqual(self.send(new, 2, "planner").status_code, 200)
        self.assertEqual(self.send(move, 3, "planner").status_code, 200)
        self.assertEqual(self.send(advance, 4, "planner").json()["schedule"][0]["status"], "blocked")
        self.assertEqual(self.send(receipt, 5).status_code, 422)
        accepted = self.send({**receipt, "id": "OTHER", "at": 212}, 5).json()
        self.assertEqual(accepted["state"]["work"][0]["inputs"][0], "RED-X")
        self.assertEqual(accepted["revision"], 6)
        prior = self.request("GET", self.url + "?revision=1", who="viewer").json()
        self.assertEqual(orders, prior["delivery"]["orders"])

    def test_mrp_shared_forecast_and_receipts(self):
        self.url = "/api/v1/workshops/mrp"
        original = self.request("GET", self.url, who="viewer").json()
        self.assertEqual(original["mrp"]["items"]["TERM"]["suggested"], 20)
        plan = original["state"]["mrp"]["plan"]
        plan["demands"][0]["sets"] = 5
        proposal = dict(type="mrp_plan", plan=plan)
        for role in ("viewer", "operator"):
            self.assertEqual(self.send(proposal, who=role).status_code, 403)
        result = self.send(proposal, who="planner")
        self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual(result.json()["mrp"]["items"]["RED"]["suggested"], 3000)
        supply = dict(type="mrp_supply", id="IN-003", item="RED", qty=3000, at=180)
        self.assertEqual(self.send(supply, 1, "operator").status_code, 403)
        saved = self.send(supply, 1, "planner").json()
        self.assertEqual(saved["mrp"]["items"]["RED"]["suggested"], 0)
        self.assertEqual(saved["mrp"]["items"]["RED"]["free"], 3000)
        self.assertEqual(self.send(supply, 2, "planner").status_code, 422)
        receipt = dict(type="mrp_receive", id="IN-003", lot="R-X", qty=2000, at=120)
        for role in ("planner", "viewer"):
            self.assertEqual(self.send(receipt, 2, role).status_code, 403)
        self.assertEqual(self.send({**receipt, "qty": 3001}, 2).status_code, 422)
        self.assertEqual(self.send({**receipt, "lot": "R-01"}, 2).status_code, 422)
        key = str(uuid4())
        actual = self.send(receipt, 2, key=key).json()
        self.assertEqual(self.send(receipt, 2, key=key).json(), actual)
        self.assertEqual(actual["mrp"]["items"]["RED"]["free"], 5000)
        self.assertEqual(actual["state"]["mrp"]["supplies"]["IN-003"]["remaining"], 1000)
        change = dict(type="mrp_reschedule", id="IN-003", at=210)
        self.assertEqual(self.send(change, 3).status_code, 403)
        self.assertEqual(self.send(change, 2, "planner").status_code, 409)
        self.assertEqual(self.send(change, 3, "planner").status_code, 200)
        cancel = dict(type="mrp_cancel", id="IN-003")
        self.assertEqual(self.send(cancel, 4).status_code, 403)
        self.assertEqual(self.send(cancel, 4, "planner").status_code, 200)
        self.assertEqual(self.send({**receipt, "lot": "R-Y", "qty": 1}, 5).status_code, 422)
        now = self.request("GET", self.url, who="viewer").json()
        self.assertEqual(now["revision"], 5)
        self.assertEqual(now["state"]["lots"]["R-X"]["counts"]["good"], 2000)
        self.assertNotIn("R-X", self.request("GET", self.url + "?revision=2").json()["state"]["lots"])

    def test_mrp_overlapping_receipts_from_two_clients(self):
        self.url = "/api/v1/workshops/mrp"
        barrier = threading.Barrier(2, timeout=10)

        def attempt(lot):
            barrier.wait()
            return self.send(dict(type="mrp_receive", id="IN-002", lot=lot, qty=5, at=1)).status_code

        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(sorted(pool.map(attempt, ["T-A", "T-B"])), [200, 409])
        after = self.request("GET", self.url).json()
        self.assertEqual(after["revision"], 1)
        self.assertEqual(after["state"]["mrp"]["supplies"]["IN-002"]["remaining"], 1)
        self.assertEqual(after["mrp"]["items"]["TERM"]["free"], 15)

    def test_idempotence_and_old_revision(self):
        action = dict(type="forecast", id="E2", eta=205)
        key = str(uuid4())
        first = self.send(action, key=key)
        self.assertEqual(first.status_code, 200, first.text)
        self.assertEqual(first.json()["revision"], 1)
        self.assertEqual(self.send(action, key=key).json(), first.json())
        self.assertEqual(self.send({**action, "eta":210}, key=key).status_code, 409)
        self.assertEqual(self.send(action).status_code, 409)
        self.assertEqual(self.request("GET", self.url + "?revision=0").json()["revision"], 0)
        current = self.request("GET", self.url).json()
        self.assertEqual(current["journal"][0]["actor"], "operator")
        self.assertEqual(next(r for r in current["schedule"] if r["id"] == "D2")["a"], 205)

    def test_roles_and_bad_quantities_rollback(self):
        issue = dict(type="issue", method="base")
        self.assertEqual(self.send(issue).status_code, 403)
        self.assertEqual(self.send(issue, who="planner").status_code, 403)
        bad = dict(type="finish", id="E2", at=180, counts=[dict(good=2,hold=0,scrap=0)])
        self.assertEqual(self.send(bad).status_code, 422)
        self.assertEqual(self.request("GET",self.url).json()["revision"], 0)
        good = {**bad,"counts":[dict(good=0,hold=1,scrap=0)]}
        self.assertEqual(self.send(good,who="viewer").status_code, 403)
        result = self.send(good).json()
        self.assertEqual(sum(r["status"]=="blocked" for r in result["schedule"]),3)
        self.assertEqual(self.send(issue,rev=1,who="publisher").status_code,422)
        self.assertEqual(self.request("GET", self.url).json()["revision"], 1)

    def test_quality_release_is_publisher_only_and_reschedules(self):
        held = dict(type="finish", id="E2", at=180, counts=[dict(good=0, hold=1, scrap=0)])
        self.assertEqual(self.send(held).status_code, 200)
        decision = dict(type="disposition", lot="E2-1", at=190, good=1, scrap=0, reason="再検査")
        for role in ["operator", "viewer", "planner"]:
            self.assertEqual(self.send(decision, rev=1, who=role).status_code, 403)
        result = self.send(decision, rev=1, who="publisher").json()
        self.assertEqual(next(r for r in result["schedule"] if r["id"]=="D2")["a"],190)
        self.assertEqual(result["journal"][-1]["command"]["reason"],"再検査")
        self.assertEqual(self.send(decision, rev=2, who="publisher").status_code,422)
        self.assertEqual(self.request("GET",self.url).json()["revision"],2)

    def import_example(self):
        self.url = "/api/v1/workshops/blank"
        path = Path(__file__).resolve().parents[1] / "examples" / "import.json"
        return json.loads(path.read_text(encoding="utf-8"))["events"][0]

    def test_atomic_order_import_and_retry(self):
        event = self.import_example()
        key = str(uuid4())
        for who in ["viewer", "planner", "operator"]:
            self.assertEqual(self.send(event, who=who).status_code, 403)
        saved = self.send(event, who="publisher", key=key)
        self.assertEqual(saved.status_code, 200, saved.text[:300])
        self.assertEqual(len(saved.json()["schedule"]), 14)
        self.assertEqual(self.send(event, who="publisher", key=key).json(), saved.json())
        self.assertEqual(self.send(event, who="publisher", rev=1).status_code, 422)
        state = self.request("GET", self.url).json()
        self.assertEqual(state["revision"], 1)
        self.assertEqual(state["state"]["lots"]["ST-RED"]["reserved"], 2000)
        self.assertEqual(self.request("GET", self.url+"?revision=0").json()["schedule"], [])

    def test_late_import_failure_preserves_original_inventory(self):
        event = self.import_example()
        order = event["batch"]["orders"][0]
        event["batch"]["orders"].append({**order, "id": "OF101", "sets": 3})
        res = self.send(event, who="publisher")
        self.assertEqual(res.status_code, 422)
        self.assertIn("残量不足", res.json()["detail"])
        snapshot = self.request("GET", self.url).json()
        self.assertEqual(snapshot["state"]["lots"], {})
        self.assertEqual(snapshot["state"]["catalog"]["items"], {})
        self.assertEqual(snapshot["revision"], 0)

    def test_separate_planner_and_operator_imports(self):
        event = self.import_example()
        receipts = dict(type="import", batch={"receipts":event["batch"].pop("receipts")})
        orders = dict(type="import", batch={"orders":event["batch"].pop("orders")})
        self.assertEqual(self.send(event, who="planner").status_code, 200)
        self.assertEqual(self.send(receipts, rev=1, who="operator").status_code, 200)
        self.assertEqual(self.send(orders, rev=2, who="operator").status_code, 403)
        self.assertEqual(self.send(orders, rev=2, who="planner").status_code, 200)
        forged = dict(type="import", batch={"orders": [], "commands":[{"type":"issue","method":"base"}]})
        self.assertEqual(self.send(forged, rev=3, who="planner").status_code, 422)
        self.assertEqual(self.request("GET", self.url).json()["revision"], 3)

    def test_capacity_authorization_assignment_and_rollback(self):
        self.url = "/api/v1/workshops/ready"
        path = Path(__file__).resolve().parents[1] / "examples" / "shifts.json"
        event = json.loads(path.read_text(encoding="utf-8"))["events"][0]
        for who in ["viewer", "operator"]:
            self.assertEqual(self.send(event, who=who).status_code, 403)
        value = self.send(event, who="planner")
        self.assertEqual(value.status_code, 200, value.text[:300])
        task = next(r for r in value.json()["schedule"] if r["id"] == "E2")
        assigned = {k: task[k] for k in ["lane", "worker", "tool", "family", "setup"]}
        self.assertEqual(assigned["lane"], 7)
        start = dict(type="start", id="E2", at=0)
        self.assertEqual(self.send(start, rev=1).status_code, 422)
        bad = {**start, "assigned": {**assigned, "worker": "OP02"}}
        self.assertEqual(self.send(bad, rev=1).status_code, 422)
        self.assertEqual(self.request("GET", self.url).json()["state"]["lots"]["WAF-2"]["consumed"], 0)
        self.assertEqual(self.send({**start, "assigned": assigned}, rev=1).status_code, 200)
        self.assertEqual(self.send(event, rev=1, who="planner").status_code, 409)
        deletion = dict(type="rules", rules={})
        self.assertEqual(self.send(deletion, rev=2, who="planner").status_code, 422)
        forged = dict(command=deletion, revision=2, request_id=str(uuid4()), recorded=3)
        self.assertEqual(self.request("POST", self.url + "/commands", forged, "planner").status_code, 422)
        still_running = self.request("GET", self.url).json()
        self.assertEqual(still_running["revision"], 2)
        self.assertEqual(len(still_running["journal"]), 2)
        keep = dict(type="rules", rules={"workers":event["rules"]["workers"]})
        self.assertEqual(self.send(keep, rev=2, who="planner").status_code, 200)
        current = self.request("GET", self.url).json()
        self.assertEqual(next(w for w in current["state"]["work"] if w["id"]=="E2")["actual"], assigned)
        original = self.request("GET", self.url+"?revision=0").json()
        self.assertIsNone(original["state"]["rules"])

    def test_quality_changes_delivery_without_rewriting_history(self):
        finish = dict(type="finish", id="Q1", at=155, counts=[dict(good=0, scrap=0, hold=1)])
        held = self.send(finish)
        self.assertEqual(held.status_code, 200, held.text[:300])
        self.assertIsNone(held.json()["delivery"]["orders"]["#M101"]["eta"])
        release = dict(type="disposition", lot="Q1-1", at=215, good=1, scrap=0, reason="再検査")
        self.assertEqual(self.send(release, rev=1).status_code, 403)
        released = self.send(release, rev=1, who="publisher")
        self.assertEqual(released.status_code, 200, released.text[:300])
        self.assertEqual(released.json()["delivery"]["orders"]["#M101"]["eta"], 215)
        old = self.request("GET", self.url + "?revision=1", who="viewer").json()
        self.assertIsNone(old["delivery"]["orders"]["#M101"]["eta"])

    def test_issue_snapshot_and_invalid_running_forecast_roll_back(self):
        self.url = "/api/v1/workshops/ready"
        stop = dict(lane=0, start=30, end=105, reason="保全")
        rules = dict(type="rules", rules=dict(stops=[stop]))
        view = self.send(rules, who="planner").json()
        fields = ["lane", "family", "worker", "tool", "setup"]
        slots = [[r["id"], r["a"], r["b"], {k: r[k] for k in fields}]
                 for r in view["schedule"]]
        event = dict(type="issue", method="base", snapshot=dict(version="workshop-11", slots=slots))
        slots[0][2] += 1
        self.assertEqual(self.send(event, rev=1, who="publisher").status_code, 422)
        slots[0][2] -= 1
        first = self.send(event, rev=1, who="publisher")
        self.assertEqual(first.status_code, 200, first.text[:300])
        self.assertEqual(first.json()["schedule"], view["schedule"])
        self.assertEqual(first.json()["journal"][-1]["command"], event)
        start = dict(type="start", id="G1", at=0, assigned=slots[0][3])
        self.assertEqual(self.send(start, rev=2).status_code, 200)
        forecast = self.send(dict(type="forecast", id="G1", eta=75), rev=3)
        self.assertFalse(forecast.json()["valid_forecasts"])
        self.assertEqual(self.send(dict(type="issue", method="base"), rev=4, who="publisher").status_code, 422)
        self.assertEqual(self.request("GET", self.url).json()["revision"], 4)

    def test_furnace_roles_race_atomic_grading_and_history(self):
        self.url = "/api/v1/workshops/ready"
        path = Path(__file__).resolve().parents[1] / "examples" / "furnace.json"
        recipe, load = json.loads(path.read_text(encoding="utf-8"))["events"]
        for rev, event in enumerate([recipe, load]):
            for role in ["viewer", "operator"]:
                self.assertEqual(self.send(event, rev, role).status_code, 403)
            created = self.send(event, rev, "planner")
            self.assertEqual(created.status_code, 200, created.text[:320])
        self.assertEqual(self.send(dict(type="unload_run", id="RUN01"), 2).status_code, 403)
        start = dict(type="start_run", id="RUN01", at=0, method="base",
                     assigned=dict(lane=3, setup=0, family="RCP01", worker=None, tool=None))
        self.assertEqual(self.send(start, 2, "planner").status_code, 403)
        barrier = threading.Barrier(2, timeout=10)

        def start_same_run(who):
            barrier.wait()
            return self.send(start, 2, who).status_code

        with ThreadPoolExecutor(max_workers=2) as pool:
            statuses = list(pool.map(start_same_run, ["operator", "publisher"]))
        self.assertEqual(sorted(statuses), [200, 409])
        current = self.request("GET", self.url).json()
        self.assertEqual(current["revision"], 3)
        for lot in ["WAF-1", "WAF-2"]:
            self.assertEqual(current["state"]["lots"][lot]["consumed"], 1)
        forecast = dict(type="forecast_run", id="RUN01", eta=90)
        self.assertEqual(self.send(forecast, 3).status_code, 200)
        good, hold = dict(wafer="WF-001", grade="good"), dict(wafer="WF-002", grade="hold")
        finish = dict(type="finish_run", id="RUN01", at=75, results=[hold, good])
        self.assertEqual(self.send(finish, 4, "planner").status_code, 403)
        for results in [[good], [hold, hold]]:
            self.assertEqual(self.send({**finish, "results": results}, 4).status_code, 422)
        current = self.request("GET", self.url).json()
        self.assertEqual(current["revision"], 4)
        for lot in ["E1-1", "E2-1"]:
            self.assertIsNone(current["state"]["lots"][lot]["counts"])
        key = str(uuid4())
        completed = self.send(finish, 4, key=key)
        self.assertEqual(completed.status_code, 200, completed.text[:320])
        self.assertEqual(completed.json(), self.send(finish, 4, key=key).json())
        self.assertEqual(completed.json()["revision"], 5)
        self.assertEqual([r["id"] for r in completed.json()["schedule"]
                          if r["status"] == "blocked"], ["D2", "A2", "Q2"])
        old = self.request("GET", self.url + "?revision=2").json()
        self.assertEqual(old["state"]["lots"]["WAF-2"]["consumed"], 0)
        self.assertEqual(old["state"]["runs"]["RUN01"], load["run"])

    def test_reel_registration_and_position_control(self):
        self.url = "/api/v1/workshops/ready"
        coil = dict(type="register_coil", lot="RED-1", origin=10000)
        for who in ["operator", "viewer"]:
            self.assertEqual(self.send(coil, who=who).status_code, 403)
        self.assertEqual(self.send(coil, who="planner").status_code, 200)
        self.assertEqual(self.send({**coil, "lot": "BLUE-1"}, 1, "planner").status_code, 200)
        start = dict(type="start", id="G1", at=0, offsets={"RED-1": 0, "BLUE-1": 0})
        self.assertEqual(self.send({**start, "offsets": {"RED-1": 0}}, 2).status_code, 422)
        original = self.request("GET", self.url).json()
        self.assertEqual(original["state"]["lots"]["RED-1"]["consumed"], 0)
        self.assertEqual(self.send(start, 2, "planner").status_code, 403)
        result = self.send(start, 2)
        self.assertEqual(result.status_code, 200, result.text[:240])
        self.assertEqual(len(result.json()["state"]["tracking"]["lengths"]["G1-1"]), 2)

    def test_wire_order_permissions_and_transactional_preview(self):
        self.url = "/api/v1/workshops/line"
        path = Path(__file__).resolve().parents[1] / "examples" / "wire.json"
        data = json.loads(path.read_text(encoding="utf-8"))["events"]
        for role in ["operator", "viewer"]:
            self.assertEqual(self.send(data[0], who=role).status_code, 403)
        key = str(uuid4())
        plan = self.send(data[0], 0, "planner", key)
        self.assertEqual(plan.status_code, 200, plan.text[:240])
        self.assertEqual(self.send(data[0], 0, "planner", key).json(), plan.json())
        self.assertEqual(plan.json()["state"]["lots"]["C1-2"]["consumed"], 0)
        self.assertEqual(self.send(data[0], 0, "publisher").status_code, 409)
        self.assertEqual(self.send(data[1], 1, "planner").status_code, 403)
        for i, cmd in enumerate(data[1:], 1):
            if i == 3:
                bad = dict(type="wire_order", order={**cmd["order"], "offset": 10})
                self.assertEqual(self.send(bad, i, "planner").status_code, 422)
                snap = self.request("GET", self.url).json()
                self.assertEqual(snap["revision"], i)
                self.assertNotIn("W-MID1", snap["state"]["masters"])
            role = "planner" if cmd["type"] == "wire_order" else "operator"
            result = self.send(cmd, i, role)
            self.assertEqual(result.status_code, 200, result.text[:240])
        state = self.request("GET", self.url).json()["state"]
        self.assertEqual(state["tracking"]["lengths"]["END1-1"][0]["from"], 11555)
        snapshot = self.request("GET", self.url + "?revision=4").json()["state"]
        self.assertNotIn("MID1", snapshot["tracking"]["losses"])
        self.assertEqual(snapshot["tracking"]["wire_plans"]["MID1"]["target"], 2)
        self.assertEqual(snapshot["lots"]["REV1-1"]["reserved"], 1195)

    def cutting_plan(self):
        self.url = "/api/v1/workshops/cutting"
        sample = Path(__file__).resolve().parents[1] / "examples" / "cutting.json"
        choice = execute(json.loads(sample.read_bytes()))["cutting"]["choices"][0]
        return dict(type="cut_plan", plan=choice["plan"])

    def priced_plan(self):
        self.url = "/api/v1/workshops/cutcost"
        sample = Path(__file__).resolve().parents[1] / "examples" / "cutting-cost.json"
        choice = execute(json.loads(sample.read_bytes()))["cutting"]["choices"][0]
        return dict(type="cut_plan", plan=choice["plan"])

    def test_reprice_on_commit_and_protect_the_journal(self):
        action = self.priced_plan()
        plan = action["plan"]
        bad = dict(plan, estimate=dict(plan["estimate"], total=1))
        self.assertEqual(self.send(action, who="operator").status_code, 403)
        for altered in (bad, dict(plan, slots=[[0, 26, 3], [0, 14, 8]]),
                        dict(plan, query=dict(plan["query"], costing=None))):
            self.assertEqual(self.send(dict(action, plan=altered), who="planner").status_code, 422)
        self.assertEqual(self.request("GET", self.url).json()["revision"], 0)
        first = self.send(action, who="planner")
        self.assertEqual(first.status_code, 200, first.text[:220])
        self.assertEqual(self.send(action, who="publisher").status_code, 409)
        cancel = dict(type="cancel_cuts", id="COST1")
        self.assertEqual(self.send(cancel, 1, "planner").json()["state"]["work"], [])
        history = self.request("GET", self.url + "?revision=1").json()
        self.assertEqual(history["state"]["cutting"]["batches"]["COST1"]["estimate"]["total"], 6390250)

    def test_parallel_cut_start_and_stock_isolation(self):
        action = self.priced_plan()
        self.assertEqual(self.send(action, who="planner").status_code, 200)
        a = dict(type="start", id="COST1-01", at=0, offsets={"R-03": 0})
        b = dict(type="start", id="COST1-02", at=0, offsets={"R-04": 0})
        self.assertEqual(self.send(a, 1).status_code, 200)
        self.assertEqual(self.send(b, 1).status_code, 409)
        current = self.send(b, 2).json()
        self.assertEqual([r["lane"] for r in current["schedule"]], [2, 8])
        self.assertEqual([r["status"] for r in current["schedule"]], ["running", "running"])
        self.assertEqual(current["state"]["lots"]["R-04"]["consumed"], 960)
        self.assertEqual(current["state"]["lots"]["R-03"]["consumed"], 1645)

    def test_cutting_roles_replay_quality_and_cancel(self):
        action = self.cutting_plan()
        for role in ["operator", "viewer"]:
            self.assertEqual(self.send(action, who=role).status_code, 403)
        key = str(uuid4())
        first = self.send(action, who="planner", key=key)
        self.assertEqual(first.status_code, 200, first.text[:220])
        self.assertEqual(first.json(), self.send(action, who="planner", key=key).json())
        self.assertEqual(first.json()["state"]["lots"]["R-04"]["reserved"], 960)
        start = dict(type="start", id="NEST1-01", offsets={"R-04": 0}, at=0)
        self.assertEqual(self.send(start, 1).status_code, 200)
        finish = dict(type="finish", id="NEST1-01", at=16, counts=[
            dict(good=q, hold=0, scrap=0) for q in [20, 600, 330]])
        self.assertEqual(self.send(finish, 2).status_code, 422)
        finish["counts"][0].update(good=0, scrap=20)
        self.assertEqual(self.send(finish, 2).status_code, 200)
        undo = dict(type="cancel_cuts", id="NEST1")
        self.assertEqual(self.send(undo, 3).status_code, 403)
        after = self.send(undo, 3, "planner").json()
        self.assertEqual(after["revision"], 4)
        self.assertEqual(after["state"]["lots"]["R-01"]["reserved"], 0)
        self.assertEqual(after["state"]["lots"]["R-04"]["consumed"], 960)
        old = self.request("GET", self.url + "?revision=1").json()["state"]
        self.assertEqual(old["lots"]["R-01"]["reserved"], 2240)

    def test_cutting_competing_reservations_and_invalid_payloads(self):
        action = self.cutting_plan()
        for plan in [None, dict(action["plan"], method="ga"), dict(action["plan"], slots=[]),
                     dict(action["plan"], groups=[dict(stock=99, parts=[1])])]:
            self.assertEqual(self.send(dict(type="cut_plan", plan=plan), who="planner").status_code, 422)
        self.assertEqual(self.request("GET", self.url).json()["revision"], 0)
        gate = threading.Barrier(2, timeout=10)

        def race(role):
            gate.wait()
            return self.send(action, who=role).status_code

        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(sorted(pool.map(race, ["planner", "publisher"])), [200, 409])
        self.assertEqual(self.send(action, 1, "planner").status_code, 422)
        self.assertEqual(self.request("GET", self.url).json()["revision"], 1)

    def test_partial_repair_shared_revision_conflict_and_retry(self):
        self.url = "/api/v1/workshops/service"
        path = Path(__file__).resolve().parents[1] / "examples" / "repair.json"
        events = json.loads(path.read_text("utf8"))["events"]
        self.assertEqual(self.send(events[0], who="operator").status_code, 403)
        self.assertEqual(self.send(events[0], who="planner").status_code, 200)
        self.assertEqual(self.send(events[0], who="publisher").status_code, 409)
        self.assertEqual(self.send(events[1], 1).status_code, 200)
        self.assertEqual(self.send(events[2], 2).status_code, 200)
        bad = dict(type="unit_order", order=dict(events[3]["order"], inputs=["D1-1", "BOARD-B", "CASE-01"]))
        self.assertEqual(self.send(bad, 3, "planner").status_code, 422)
        for n, event in enumerate(events[3:], 3):
            role = "planner" if n == 3 else "operator"
            key = str(uuid4())
            first = self.send(event, n, role, key=key)
            self.assertEqual(first.status_code, 200, first.text[:250])
            self.assertEqual(first.json(), self.send(event, n, role, key=key).json())
        snapshot = self.request("GET", self.url).json()
        self.assertEqual(snapshot["revision"], 6)
        t = snapshot["state"]["tracking"]
        self.assertEqual(t["parts"]["B1"][1]["identity"], "EXT:PCB-0801")
        self.assertEqual(t["parts"]["B1"][0]["use_no"], 1)
        prev = self.request("GET", self.url + "?revision=3").json()["state"]
        self.assertNotIn("B1", prev["tracking"]["parts"])
        self.assertEqual(prev["tracking"]["kept"]["D1-1"], "SYS-1001")
        self.assertEqual(prev["lots"]["D1-2"]["counts"]["hold"], 1)

    def test_serialized_recovery_race_substitute_and_replay(self):
        self.url = "/api/v1/workshops/line"
        data = dict(serial="SN-1001", action="disassemble", id="R1", due=215, inputs=[], reason="端子交換")
        remove = dict(type="unit_order", order=data)
        for role in ["operator", "viewer"]:
            self.assertEqual(self.send(remove, who=role).status_code, 403)
        gate = threading.Barrier(2, timeout=10)

        def race(who):
            gate.wait()
            return self.send(remove, who=who).status_code

        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(sorted(pool.map(race, ["planner", "publisher"])), [200, 409])
        self.assertEqual(self.send(remove, 1, "planner").status_code, 422)
        self.assertEqual(self.send(dict(type="start", id="R1", at=75), 1).status_code, 200)
        counts = [dict(good=q, hold=0, scrap=0) for q in (800, 800, 1)]
        done = dict(type="finish", id="R1", at=85, counts=counts)
        self.assertEqual(self.send(done, 2).status_code, 200)
        data.update(action="rebuild", id="A2", inputs=["R1-1", "R1-2", "PIN-C"])
        self.assertEqual(self.send(remove, 3, "planner").status_code, 422)
        data["inputs"][-1] = "PIN-B"
        self.assertEqual(self.send(remove, 3, "planner").status_code, 200)
        start = dict(type="start", id="A2", at=85, offsets={"R1-1": 0, "R1-2": 0})
        key = str(uuid4())
        first = self.send(start, 4, key=key)
        self.assertEqual(first.status_code, 200, first.text[:240])
        self.assertEqual(first.json(), self.send(start, 4, key=key).json())
        result = self.send(dict(type="finish", id="A2", at=105, counts=counts[-1:]), 5).json()
        self.assertEqual(result["revision"], 6)
        state = result["state"]
        self.assertEqual(state["lots"]["PIN-B"]["consumed"], 1)
        self.assertEqual(state["lots"]["PIN-C"]["consumed"], 0)
        self.assertEqual(state["tracking"]["parts"]["A2"][2]["identity"], "PIN-B#1")
        old = self.request("GET", self.url + "?revision=0").json()["state"]
        self.assertEqual(len(old["tracking"]["units"]["SN-1001"]), 1)
        self.assertNotIn("R1-1", old["lots"])

    def test_two_clients_only_one_consumption(self):
        self.url = "/api/v1/workshops/ready"
        event = dict(type="start",id="G1",at=5)
        barrier = threading.Barrier(2,timeout=10)
        def race(who):
            barrier.wait()
            return self.send(event,who=who).status_code
        with ThreadPoolExecutor(max_workers=2) as pool:
            statuses=list(pool.map(race,["operator","publisher"]))
        self.assertEqual(sorted(statuses),[200,409])
        s=self.request("GET",self.url).json()
        self.assertEqual(s["state"]["lots"]["RED-1"]["consumed"],1000)
        self.assertEqual(len(s["journal"]),1)

    def test_master_revision_and_unstarted_edit(self):
        state=self.request("GET",self.url).json()["state"]
        spec=state["masters"]["DIE"][0]
        spec["minutes"]=45
        result=self.send(dict(type="master",previous=1,spec=spec),who="planner")
        self.assertEqual(result.status_code,200,result.text)
        updated=self.send(dict(type="revise",id="D2",revision=2,due=200,inputs=["E2-1"]),rev=1,who="planner")
        self.assertEqual(updated.status_code,200)
        w={r["id"]:r for r in updated.json()["state"]["work"]}
        self.assertEqual(w["D1"]["spec"]["minutes"],20)
        self.assertEqual(w["D2"]["spec"]["minutes"],45)


if __name__ == "__main__":
    unittest.main()
