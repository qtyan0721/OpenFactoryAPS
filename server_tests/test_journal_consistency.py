"""Replay and retry invariants at the workshop commit boundary."""
import json
import unittest
from unittest.mock import patch
from uuid import uuid4

from fastapi import HTTPException

from server import core
from server_tests import test_planning as existing


def receipt(index, qty=1):
    return dict(type="receive", lot=f"L{index}", material=dict(item="試験品", unit="個", qty=qty))


def replay(count, recorded, method):
    return dict(schema="aps.workshop.v1", seed="blank", method=method, recorded=recorded,
                events=[receipt(i) for i in range(count)])


def size(request):
    return len(json.dumps(request, ensure_ascii=False, separators=(",", ":")).encode())


class ReplaySizeTests(unittest.TestCase):
    def test_reopening_must_fit_without_relaxing_validation_of_the_new_event(self):
        # A small limit exercises the same digit transition without a large DB fixture.
        limit = size(replay(10, 10, "base"))
        for method in ("base", "ga", "sa", "mix"):
            pending = replay(10, 9, method)
            with self.subTest(method=method), patch.object(core, "MAX_INPUT_BYTES", size(pending)):
                with self.assertRaises(HTTPException) as err:
                    core.execute(pending)
                self.assertEqual(err.exception.status_code, 413)
            with patch.object(core, "MAX_INPUT_BYTES", limit):
                self.assertEqual(core.execute(pending)["revision"], 10)
                self.assertEqual(pending["recorded"], 9)
                self.assertEqual(core.execute(replay(10, 10, "base"))["revision"], 10)
        with patch.object(core, "MAX_INPUT_BYTES", size(replay(10, 10, "ga"))):
            # Keep older records accessible when the requested read itself fits.
            self.assertEqual(core.execute(replay(10, 10, "ga"))["revision"], 10)


class JournalWrites(unittest.TestCase):
    setUp = existing.PlanningTests.setUp
    request = existing.PlanningTests.request
    send = existing.WorkshopTests.send
    url = "/api/v1/workshops/blank"

    def test_retry_ignores_object_key_order_but_preserves_json_types(self):
        key = str(uuid4())
        self.assertEqual(self.send(receipt(0), key=key).status_code, 200)
        reordered = dict(material=dict(qty=1, unit="個", item="試験品"), lot="L0", type="receive")
        self.assertEqual(self.send(reordered, key=key).status_code, 200)
        for changed in (True, 1.0, 2, "1"):
            with self.subTest(value=repr(changed)):
                self.assertEqual(self.send(receipt(0, changed), key=key).status_code, 409)
        self.assertEqual(self.send(receipt(1, True), rev=1).status_code, 422)
        result = self.request("GET", self.url).json()
        self.assertEqual(result["revision"], 1)
        self.assertEqual(result["journal"][0]["command"], receipt(0))

    def test_oversize_update_rolls_back_event_and_revision_and_can_retry(self):
        for i in range(9):
            self.assertEqual(self.send(receipt(i), rev=i).status_code, 200)
        body = dict(revision=9, request_id=str(uuid4()), command=receipt(9), method="ga")
        with patch.object(core, "MAX_INPUT_BYTES", size(replay(10, 9, "ga"))):
            response = self.request("POST", self.url + "/commands", body, "operator")
            self.assertEqual(response.status_code, 413)
            self.assertEqual(self.request("GET", self.url).json()["revision"], 9)
        with patch.object(core, "MAX_INPUT_BYTES", size(replay(10, 10, "base"))):
            self.assertEqual(self.request("POST", self.url + "/commands", body, "operator").status_code, 200)
            self.assertEqual(self.request("GET", self.url).json()["revision"], 10)
