"""A process boundary around the Rust scheduler. The client never selects a binary."""
import json
import os
import subprocess
from pathlib import Path
from threading import BoundedSemaphore

from fastapi import HTTPException

ROOT = Path(__file__).resolve().parents[1]
BIN = ROOT / "target" / "release" / ("schedule-core.exe" if os.name == "nt" else "schedule-core")
AVAILABLE = BoundedSemaphore(4)


def solve(model: dict, params: dict) -> dict:
    return execute({"schema": "aps.demo.v1", "model": model, **params})


def execute(request: dict) -> dict:
    payload = json.dumps(request, ensure_ascii=False, separators=(",", ":")).encode()
    if len(payload) > 4 * 1024 * 1024:
        raise HTTPException(413, "計算データが上限を超えています。")
    if not AVAILABLE.acquire(timeout=1):
        raise HTTPException(503, "計算が混み合っています。")
    try:
        proc = subprocess.run(
            [str(BIN)], input=payload, capture_output=True, timeout=15, check=False,
            env={k: v for k, v in os.environ.items() if k.upper() in {
                "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "LANG"
            }},
        )
        if proc.returncode == 2 and request["schema"] == "aps.workshop.v1":
            err = proc.stderr.decode("utf-8", "replace").strip()
            raise HTTPException(422, err.removeprefix("schedule-core: ")[:180])
        if proc.returncode == 2:
            raise HTTPException(422, "計画条件が不正か、設備停止が固定作業と重なっています。")
        if proc.returncode != 0:
            raise HTTPException(503, "計算に失敗しました。")
        return json.loads(proc.stdout)
    except subprocess.TimeoutExpired as exc:
        raise HTTPException(504, "日程計算の時間上限を超えました。") from exc
    except (OSError, ValueError) as exc:
        raise HTTPException(503, "計算エンジンを利用できません。") from exc
    finally:
        AVAILABLE.release()
