"""QA09: rejected backdated starts do not spend stock or advance shared history."""
import unittest
from uuid import uuid4

from server_tests import test_planning as existing


class CrewHistoryTests(unittest.TestCase):
    setUp = existing.PlanningTests.setUp
    request = existing.PlanningTests.request
    send = existing.WorkshopTests.send
    url = "/api/v1/workshops/ready"

    def test_overlap_rolls_back_and_retry_after_duty_spends_stock_once(self):
        workers = [dict(id=k, skills=["Q"]) for k in ("A", "B")]
        crew = dict(code="GAT", skill="Q", crew=dict(counts=[0, 2, 0]))
        rules = dict(type="rules", rules=dict(labor={}, workers=workers, processes=[crew]))

        def start(result, job, at):
            self.assertEqual(result.status_code, 200, result.text)
            row = next(r for r in result.json()["schedule"] if r["id"] == job)
            assigned = {k: row.get(k) for k in ("lane", "setup", "family", "worker", "tool", "team")}
            return dict(type="start", id=job, at=at, assigned=assigned)

        first = start(self.send(rules, who="planner"), "G1", 0)
        self.assertEqual(first["assigned"]["worker"], "A")
        self.assertEqual(self.send(first, 1).status_code, 200)
        finish = dict(type="finish", id="G1", at=30, counts=[dict(good=1000, hold=0, scrap=0)])
        self.assertEqual(self.send(finish, 2).status_code, 200)
        single = dict(workers=[workers[1]], processes=[dict(code="EPI", skill="Q")])
        saved = self.send(dict(type="rules", rules=single), 3, who="planner")
        second = start(saved, "E1", 15)
        key = str(uuid4())
        rejected = self.send(second, 4, key=key)
        self.assertEqual(rejected.status_code, 422)
        self.assertIn("G1", rejected.json()["detail"])
        self.assertIn("B", rejected.json()["detail"])
        before = self.request("GET", self.url).json()
        self.assertEqual(before["revision"], 4)
        self.assertEqual(before["journal"], saved.json()["journal"])
        self.assertEqual(before["state"]["lots"]["WAF-1"]["consumed"], 0)

        second["at"] = 30
        for _ in range(2):
            result = self.send(second, 4, key=key)
            self.assertEqual(result.status_code, 200, result.text)
            self.assertEqual(result.json()["revision"], 5)
            self.assertEqual(result.json()["state"]["lots"]["WAF-1"]["consumed"], 1)
        self.assertEqual(self.send(second, 4).status_code, 409)
