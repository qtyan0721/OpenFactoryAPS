"""QA10: planned lots must not acknowledge a partial stock import."""
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

from server_tests import test_planning as existing


class ReceiptLots(unittest.TestCase):
    setUp = existing.PlanningTests.setUp
    request = existing.PlanningTests.request
    send = existing.WorkshopTests.send
    url = "/api/v1/workshops/delivery"

    def test_mixed_receipts_roll_back_and_can_be_corrected(self):
        key = str(uuid4())
        batch = dict(receipts=[dict(lot="NEW-T", item="TERM", qty=9),
                               dict(lot="@IN-101", item="RED", qty=2000)])
        cmd = {"type": "import", "batch": batch}
        response = self.send(cmd, key=key)
        self.assertEqual(response.status_code, 422)
        self.assertIn("@IN-101", response.json()["detail"])
        before = self.request("GET", self.url).json()
        self.assertEqual(before["revision"], 0)
        self.assertEqual(before["journal"], [])
        self.assertNotIn("NEW-T", before["state"]["lots"])
        self.assertEqual(before["state"]["lots"]["@IN-101"]["reserved"], 1000)

        # Keep the ordinary receipt, and post the expected delivery separately.
        batch["receipts"].pop()
        self.assertEqual(self.send(cmd, key=key).status_code, 200)
        arrival = dict(type="mrp_receive", id="IN-101", lot="RED-A", qty=2000, at=30)
        self.assertEqual(self.send(arrival, rev=1).status_code, 200)
        retry = self.send(cmd, key=key)
        self.assertEqual(retry.status_code, 200)
        after = retry.json()
        self.assertEqual(after["revision"], 2)
        lots = after["state"]["lots"]
        self.assertNotIn("@IN-101", lots)
        self.assertEqual(lots["NEW-T"]["counts"]["good"], 9)
        self.assertEqual(lots["RED-A"]["reserved"], 1000)
        self.assertEqual(after["mrp"]["items"]["RED"]["free"], 1000)

    def test_stale_import_rechecked_after_partial_delivery(self):
        barrier = threading.Barrier(2, timeout=10)
        bad = {"type": "import", "batch": {"receipts": [
            dict(lot="UNRELATED", item="TERM", qty=9),
            dict(lot="@IN-101", item="RED", qty=1400)]}}
        arrival = dict(type="mrp_receive", id="IN-101", lot="PART", qty=600, at=10)

        def submit(command):
            barrier.wait()
            return self.send(command).status_code

        with ThreadPoolExecutor(max_workers=2) as pool:
            received, imported = pool.map(submit, [arrival, bad])
        self.assertEqual(received, 200)
        self.assertIn(imported, (409, 422))
        # A refresh now exposes exactly 1,400 outstanding. That must not
        # turn an invalid row into an already-registered physical receipt.
        self.assertEqual(self.send(bad, rev=1).status_code, 422)
        after = self.request("GET", self.url).json()
        self.assertEqual(after["revision"], 1)
        self.assertEqual(after["state"]["mrp"]["supplies"]["IN-101"]["remaining"], 1400)
        self.assertEqual(after["mrp"]["items"]["RED"]["free"], 600)
        self.assertNotIn("UNRELATED", after["state"]["lots"])
