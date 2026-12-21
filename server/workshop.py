"""Serialize writes per workshop, validate with the same Rust kernel as the UI."""
import json
from typing import Literal
from uuid import UUID

from fastapi import Depends, HTTPException
from psycopg.types.json import Jsonb
from pydantic import BaseModel, ConfigDict, Field

from .core import execute

Method = Literal["base", "ga", "sa", "mix"]
Seed = Literal["demo", "ready", "blank", "line", "service", "cutting", "cutcost", "mrp", "delivery", "dispatch", "staff", "workforce", "revisions", "lifecycle"]
PATH = "/api/v1/workshops/{name}"
OPERATIONS = {"mrp_receive", "start", "forecast", "finish", "receive", "start_run", "forecast_run", "finish_run"}
PLANNING = {"master_draft", "master_submit", "undo_plan", "redo_plan", "mrp_delivery", "mrp_time", "mrp_rebind", "mrp_plan", "mrp_supply", "mrp_cancel", "mrp_reschedule", "cut_plan", "cancel_cuts", "wire_order", "register_coil", "unit_rule", "unit_order", "plan", "cancel", "revise", "master", "rules", "furnace_recipe", "load_run", "unload_run"}
STALE = "他の端末から更新されました。最新版を取得して入力を確認してください。"


class Submit(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: int = Field(ge=0, le=1000, strict=True)
    request_id: UUID
    command: dict
    method: Method = "base"


def install(app, connect, actor):
    def entries(con, name, revision):
        rows = con.execute(
            "SELECT e.revision, e.actor, e.recorded_at, e.command, c.calculation "
            "FROM aps_event e LEFT JOIN aps_issue_calculation c USING (workshop, revision) "
            "WHERE e.workshop=%s AND e.revision<=%s ORDER BY e.revision",
            (name, revision)
        ).fetchall()
        for row in rows:
            if row["calculation"] is None:
                del row["calculation"]
        if len(rows) != revision:
            raise HTTPException(503, "履歴に欠落があるため更新を中止しました。")
        return rows

    def render(name, rows, method, user, *, pending=False):
        # Never accept a prefix length from the caller. A just-inserted command
        # must pass the new checks before this transaction can commit.
        result = execute(dict(schema="aps.workshop.v1", seed=name, method=method,
                              recorded=len(rows) - int(pending), events=[r["command"] for r in rows]))
        result.update(actor=user[0], role=user[1], journal=rows)
        return result

    @app.get(PATH)
    def read(name: Seed, method: Method = "base", revision: int | None = None, user=Depends(actor)):
        with connect() as con:
            current = con.execute("SELECT revision FROM aps_workshop WHERE name=%s", (name,)).fetchone()
            ver = current["revision"] if revision is None else revision
            if not 0 <= ver <= current["revision"]:
                raise HTTPException(404, "指定の版がありません。")
            rows = entries(con, name, ver)
        return render(name, rows, method, user)

    @app.post(PATH + "/commands")
    def write(name: Seed, body: Submit, user=Depends(actor)):
        kind = body.command.get("type")
        if not isinstance(kind, str) or kind not in OPERATIONS | PLANNING | {"issue", "disposition", "import", "master_review", "master_retire"}:
            raise HTTPException(422, "未対応の操作です。")
        importing = kind == "import"
        allowed = False
        if importing:
            batch = body.command.get("batch")
            if not isinstance(batch, dict):
                raise HTTPException(422, "取込データの形式が不正です。")
            # Mixed stock receipts and planning require both permissions.
            allowed = ((user[1] == "planner" and not batch.get("receipts"))
                       or (user[1] == "operator" and set(batch) == {"receipts"}))
        if not (allowed or user[1] == "publisher" or (user[1] == "planner" and kind in PLANNING)
                or (user[1] == "operator" and kind in OPERATIONS)):
            raise HTTPException(403, "この操作を行う権限がありません。")
        if len(json.dumps(body.command, ensure_ascii=False).encode()) > (192_000 if importing or kind in {"master_draft", "mrp_plan", "cut_plan", "rules", "issue", "load_run", "finish_run", "start", "start_run", "unit_rule"} else 3000):
            raise HTTPException(413, "登録内容が大きすぎます。")
        if kind in {"start", "start_run"} and "assigned" in body.command and body.command.get("method", "base") != body.method:
            raise HTTPException(422, "着手時の計算方式が表示中の方式と異なります。")
        if kind == "cut_plan" and (not isinstance(body.command.get("plan"), dict)
                                   or body.command["plan"].get("method") != body.method):
            raise HTTPException(422, "取り合わせの計算方式を確認してください。")
        if kind == "issue" and body.command.get("method") != body.method:
            raise HTTPException(422, "表示中の計算方式と確定対象が異なります。")
        with connect() as con:
            current = con.execute("SELECT revision FROM aps_workshop WHERE name=%s FOR UPDATE",
                                  (name,)).fetchone()["revision"]
            duplicate = con.execute(
                "SELECT * FROM aps_event WHERE workshop=%s AND request_id=%s", (name, body.request_id)
            ).fetchone()
            if duplicate:
                # JSONB may reorder keys. Python equality also equates true, 1 and 1.0.
                if (duplicate["actor"] != user[0] or duplicate["revision"] != body.revision + 1
                        or json.dumps(duplicate["command"], sort_keys=True) != json.dumps(body.command, sort_keys=True)):
                    raise HTTPException(409, "同じ要求番号に異なる登録内容が指定されています。")
                return render(name, entries(con, name, current), body.method, user)
            if current != body.revision:
                raise HTTPException(409, STALE)
            if kind == "master_review" and body.command.get("approve") is True:
                code = body.command.get("id")
                if not isinstance(code, str):
                    raise HTTPException(422, "改訂番号を指定してください。")
                conflict = con.execute(
                    "SELECT 1 FROM aps_event WHERE workshop=%s AND actor=%s "
                    "AND command->>'type' IN ('master_submit','master_draft') AND command->>'id'=%s LIMIT 1",
                    (name, user[0], code),
                ).fetchone()
                if conflict:
                    raise HTTPException(403, "作成者・申請者と異なる管理・確定担当者が承認してください。")
            if kind in {"undo_plan", "redo_plan"}:
                target = body.command.get("target")
                if type(target) is not int or not 1 <= target <= current:
                    raise HTTPException(422, "変更番号を確認してください。")
                if user[1] != "publisher":
                    owner = con.execute(
                        "SELECT actor FROM aps_event WHERE workshop=%s AND revision=%s",
                        (name, target),
                    ).fetchone()
                    if not owner or owner["actor"] != user[0]:
                        raise HTTPException(403, "他の担当者の計画変更を戻すには管理・確定権限が必要です。")
            if current >= 1000:
                raise HTTPException(409, "試行版の履歴上限に達しました。")
            con.execute(
                "INSERT INTO aps_event(workshop,revision,request_id,actor,command) "
                "VALUES(%s,%s,%s,%s,%s)",
                (name, current + 1, body.request_id, user[0], Jsonb(body.command)),
            )
            result = render(name, entries(con, name, current + 1), body.method, user, pending=True)
            if kind == "issue":
                # Stamp the accepted kernel result, never an unverified client label.
                basis = result["calculation"]
                con.execute(
                    "INSERT INTO aps_issue_calculation(workshop,revision,calculation) VALUES(%s,%s,%s)",
                    (name, current + 1, Jsonb(basis)),
                )
                result["journal"][-1]["calculation"] = basis
            con.execute("UPDATE aps_workshop SET revision=revision+1 WHERE name=%s", (name,))
        return result
