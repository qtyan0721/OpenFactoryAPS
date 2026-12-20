"""Integration tests use a fresh schema per test and a dedicated test database."""
import json
import os
import secrets
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import psycopg
from fastapi.testclient import TestClient
from psycopg import sql
from psycopg.conninfo import make_conninfo

from server.api import create_app, user_list

FACTORY = "/api/v1/boards/factory"
TINY = "/api/v1/boards/tiny"
INPUT = dict(revision=1, mode="mix", budget=1200, seed=42, protect_lateness=True)
SHUTDOWN = dict(revision=1, reason="tool change", stops=[dict(m=0, start=30, end=90)])


class PlanningTests(unittest.TestCase):
    def setUp(self):
        self.keys = {name: secrets.token_hex(24) for name in ["planner", "viewer", "publisher", "other"]}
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


if __name__ == "__main__":
    unittest.main()
