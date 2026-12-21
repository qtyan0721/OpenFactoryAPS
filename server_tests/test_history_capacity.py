"""Rollbacks and duplicate requests on a dedicated, disposable workshop."""
import unittest
from uuid import uuid4

import psycopg

from server_tests import test_planning as existing


class HistoryCapacityTests(unittest.TestCase):
    setUp = existing.PlanningTests.setUp
    request = existing.PlanningTests.request
    send = existing.WorkshopTests.send
    url = "/api/v1/workshops/ready"

    def fill(self, count):
        with psycopg.connect(self.dsn) as db:
            db.execute(
                "INSERT INTO aps_event(workshop,revision,request_id,actor,command) "
                "SELECT 'ready',i,gen_random_uuid(),'planner',jsonb_build_object('type','mrp_time','at',i) "
                "FROM generate_series(1,%s) AS i", (count,))
            db.execute("UPDATE aps_workshop SET revision=%s WHERE name='ready'", (count,))

    def test_last_slot_cannot_be_used_for_a_new_launch(self):
        self.fill(999)
        cmd = dict(type="start", id="G1", at=999)
        res = self.send(cmd, 999)
        self.assertEqual(res.status_code, 422)
        self.assertIn("完了", res.json()["detail"])
        persisted = self.request("GET", self.url).json()
        self.assertEqual(persisted["revision"], 999)
        self.assertEqual(persisted["state"]["lots"]["RED-1"]["consumed"], 0)
        self.assertEqual(persisted["capacity"]["free_events"], 1)
        with psycopg.connect(self.dsn) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM aps_event").fetchone()[0], 999)

    def test_competing_launch_and_plan_cannot_use_the_reserved_completion(self):
        self.fill(998)
        key = str(uuid4())
        cmd = dict(type="start", id="G1", at=998)
        self.assertEqual(self.send(cmd, 998, key=key).status_code, 200)
        for other, who in [(dict(type="rules", rules={}), "planner"),
                           (dict(type="start", id="E1", at=1001), "operator")]:
            self.assertEqual(self.send(other, 999, who).status_code, 422)
        retry = self.send(cmd, 998, key=key).json()
        self.assertEqual(retry["revision"], 999)
        self.assertEqual(retry["state"]["lots"]["RED-1"]["consumed"], 1000)
        self.assertEqual(retry["capacity"]["completion_events"], 1)
        self.assertEqual(retry["capacity"]["free_events"], 0)
        done = dict(type="finish", id="G1", at=1030, counts=[dict(good=1000, hold=0, scrap=0)])
        key = str(uuid4())
        for _ in range(2):
            res = self.send(done, 999, key=key)
            self.assertEqual(res.status_code, 200)
            self.assertEqual(res.json()["revision"], 1000)
            self.assertEqual(res.json()["capacity"]["completion_events"], 0)
            self.assertEqual(res.json()["state"]["lots"]["G1-1"]["counts"]["good"], 1000)

    def test_issue_metadata_survives_retries_and_subsequent_method_changes(self):
        cmd = dict(type="issue", method="base")
        key = str(uuid4())
        accepted = self.send(cmd, 0, "publisher", key).json()
        basis = accepted["journal"][0]["calculation"]
        self.assertEqual(basis, accepted["calculation"])
        self.assertEqual(basis["evaluation"], "lateness-v1")
        self.assertEqual(basis["method"], "base")
        self.assertEqual(self.send(cmd, 0, "publisher", key).json()["journal"], accepted["journal"])
        later = self.request("GET", self.url + "?method=ga&revision=1").json()
        self.assertEqual(later["calculation"]["method"], "ga")
        self.assertEqual(later["journal"][0]["calculation"], basis)
        self.assertEqual(later["journal"][0]["command"], cmd)
        self.assertEqual(self.request("GET", self.url + "?revision=0").json()["journal"], [])
        with psycopg.connect(self.dsn) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM aps_issue_calculation").fetchone()[0], 1)
