"""Versioned calendar, Rust proposals and transactional publication."""
import json
import os
import secrets
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal
from uuid import UUID, uuid4

import psycopg
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.responses import FileResponse, JSONResponse
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from pydantic import BaseModel, ConfigDict, Field

from .core import ROOT, solve
from . import workshop

SCHEMA = Path(__file__).with_name("schema.sql").read_text(encoding="utf-8")
DEFAULTS = {"mode": "base", "seed": 42, "budget": 1200, "protect_lateness": True}
STALE = "別の端末で計画または停止時間が更新されました。最新版を読み直してください。"


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)


class Plan(Input):
    order: list[str] = Field(min_length=3, max_length=512)
    choice: dict[str, int] = Field(max_length=512)
    delays: dict[str, int] = Field(max_length=4096)


class Proposal(Input):
    revision: int = Field(ge=1)
    mode: Literal["base", "ga", "sa", "mix", "exact"]
    seed: int = Field(ge=0, le=4294967295)
    budget: int = Field(ge=72, le=50000)
    protect_lateness: bool
    manual: Plan | None = None


class Change(Input):
    revision: int = Field(ge=1)
    reason: str = Field(min_length=1, max_length=240)


class Stop(Input):
    m: int = Field(ge=0, le=255)
    start: int = Field(ge=0, lt=660)
    end: int = Field(gt=0, le=660)


class Calendar(Change):
    stops: list[Stop] = Field(max_length=128)


class Publish(Change):
    proposal: str = Field(min_length=36, max_length=36)


def user_list(raw: str) -> list:
    # Entries are managed by the operator. Do not include raw tokens in errors.
    try:
        users = json.loads(raw)
        seen = set()
        if not isinstance(users, dict) or not users:
            raise ValueError
        for actor, record in users.items():
            key = record["token"]
            if (not actor.strip() or record["role"] not in ("viewer", "planner", "publisher", "operator")
                    or not isinstance(key, str) or not key.isascii() or not key.isalnum()
                    or len(key) < 32 or key in seen):
                raise ValueError
            seen.add(key)
        return [(v["token"], k, v["role"]) for k, v in users.items()]
    except (ValueError, KeyError, TypeError) as exc:
        raise RuntimeError("Invalid APS_USERS. See docs/server.md.") from exc


def create_app(dsn: str | None = None, users: str | None = None) -> FastAPI:
    db = dsn or os.environ["APS_DSN"]
    identities = user_list(users if users is not None else os.environ["APS_USERS"])

    def connect():
        return psycopg.connect(db, row_factory=dict_row, connect_timeout=5)

    @asynccontextmanager
    async def startup(_):
        with connect() as con:
            con.execute("SELECT pg_advisory_xact_lock(74230981)")
            con.execute(SCHEMA)
            for name in ("factory", "tiny"):
                model = json.loads((ROOT / "examples" / f"{name}.json").read_bytes())["model"]
                con.execute("INSERT INTO aps_board(name, model) VALUES(%s,%s) "
                            "ON CONFLICT (name) DO NOTHING", (name, Jsonb(model)))
                current = load(con, name)["model"]
                if {k: v for k, v in current.items() if k != "stops"} != model:
                    raise RuntimeError("Example model changed. Review and migrate the board first.")
                solve(current, DEFAULTS)
        yield

    app = FastAPI(title="OpenFactoryAPS", version="0.12.0", lifespan=startup)

    @app.exception_handler(psycopg.Error)
    async def db_error(_, __):
        return JSONResponse(status_code=503, content={"detail": "共有データベースを利用できません。"})

    def actor(authorization: str = Header(default="")):
        raw = authorization.removeprefix("Bearer ")
        if authorization.startswith("Bearer ") and raw.isascii():
            for token, name, role in identities:
                if secrets.compare_digest(token, raw):
                    return name, role
        raise HTTPException(401, "接続キーを確認してください。", headers={"WWW-Authenticate": "Bearer"})

    def planner(user=Depends(actor)):
        if user[1] not in ("planner", "publisher"):
            raise HTTPException(403, "計画の編集権限が必要です。")
        return user

    def load(con, name: str, revision: int | None = None, *, lock=False):
        sql = "SELECT * FROM aps_board WHERE name=%s" + (" FOR UPDATE" if lock else "")
        row = con.execute(sql, (name,)).fetchone()
        if not row:
            raise HTTPException(404, "該当する計画がありません。")
        if revision is not None and row["revision"] != revision:
            raise HTTPException(409, STALE)
        return row

    def save(con, name, change, who, model, *, proposal=None, solution=None):
        # The database compares the exact revision used by the Rust calculation.
        # All calendar changes, publications and audit records share one transaction.
        updated = con.execute(
            "UPDATE aps_board SET revision=revision+1, model=%s, published=%s "
            "WHERE name=%s AND revision=%s RETURNING revision",
            (Jsonb(model), Jsonb(solution) if solution is not None else None, name, change.revision)
        ).fetchone()
        if not updated:
            raise HTTPException(409, STALE)
        con.execute(
            "INSERT INTO aps_history(board,revision,action,actor,reason,proposal,stops) "
            "VALUES (%s,%s,%s,%s,%s,%s,%s)",
            (name, updated["revision"], "publish" if proposal else "calendar", who,
             change.reason, proposal, Jsonb(model.get("stops", []))),
        )
        return updated

    path = "/api/v1/boards/{name}"

    @app.get("/", include_in_schema=False)
    def home():
        return FileResponse(ROOT / "dist" / "board.html", headers={"Cache-Control": "no-store"})

    @app.get(path)
    def read(name: str, user=Depends(actor)):
        with connect() as con:
            row = load(con, name)
            return {**row, "user": user[0], "role": user[1]}

    @app.get(path + "/history")
    def history(name: str, user=Depends(actor)):
        with connect() as con:
            load(con, name)
            return con.execute(
                "SELECT revision, action, actor, reason, recorded_at, proposal, stops "
                "FROM aps_history WHERE board=%s ORDER BY revision DESC LIMIT 50",
                (name,)
            ).fetchall()

    @app.put(path + "/calendar")
    def calendar(name: str, body: Calendar, user=Depends(planner)):
        with connect() as con:
            row = load(con, name, body.revision)
        stops = sorted((z.model_dump() for z in body.stops), key=lambda z: (z["m"],z["start"],z["end"]))
        if stops == row["model"].get("stops", []):
            raise HTTPException(422, "停止条件に変更がありません。")
        model = {**row["model"], "stops": stops}
        solve(model, DEFAULTS)
        with connect() as con:
            return save(con, name, body, user[0], model)

    @app.post(path + "/proposals", status_code=201)
    def propose(name: str, body: Proposal, user=Depends(planner)):
        with connect() as con:
            row = load(con, name, body.revision)
        parameters = body.model_dump(exclude={"revision"})
        solution = solve(row["model"], parameters)
        proposal = uuid4()
        with connect() as con:
            load(con, name, body.revision, lock=True)
            con.execute(
                "INSERT INTO aps_proposal(id,board,basis,actor,parameters,solution) "
                "VALUES(%s,%s,%s,%s,%s,%s)",
                (proposal, name, body.revision, user[0], Jsonb(parameters), Jsonb(solution))
            )
        return {"proposal": proposal, "solution": solution, "revision": body.revision}

    @app.get(path + "/proposals/{proposal}")
    def inspect(name: str, proposal: UUID, user=Depends(actor)):
        with connect() as con:
            row = con.execute(
                "SELECT id,basis,actor,created_at,parameters,solution FROM aps_proposal "
                "WHERE board=%s AND id=%s", (name, proposal)
            ).fetchone()
            if not row:
                raise HTTPException(404, "計画案がありません。")
            return row

    @app.post(path + "/publish")
    def publish(name: str, body: Publish, user=Depends(actor)):
        if user[1] != "publisher":
            raise HTTPException(403, "確定権限が必要です。")
        try:
            proposal = UUID(body.proposal)
        except ValueError:
            raise HTTPException(422, "計画案の番号が不正です。") from None
        with connect() as con:
            board = load(con, name, body.revision)
            row = con.execute(
                "SELECT basis,parameters,solution FROM aps_proposal WHERE id=%s AND board=%s",
                (proposal, name)
            ).fetchone()
        if not row:
            raise HTTPException(404, "この計画に属する案がありません。")
        if row["basis"] != body.revision:
            raise HTTPException(409, STALE)
        verified = solve(board["model"], row["parameters"])
        if verified != row["solution"]:
            raise HTTPException(409, "保存した計画案を再現できません。再計算してください。")
        with connect() as con:
            return save(con, name, body, user[0], board["model"],
                        proposal=proposal, solution=verified)

    workshop.install(app, connect, actor)
    return app
