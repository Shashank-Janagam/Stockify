"""
Durable, atomic proposal store for AEGIS order confirmations.

Prevents stale, expired, cross-user, repeated, or concurrent confirmation
of the same pending_action from issuing duplicate backend orders.
"""

import json
import os
import sqlite3
import threading
import time
import uuid
from contextlib import contextmanager
from typing import Any, Dict, Iterator, Optional, Tuple

DEFAULT_PROPOSAL_TTL_SECONDS = int(os.getenv("AEGIS_PROPOSAL_TTL_SECONDS", "300"))
_DEFAULT_DB_PATH = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    "aegis_proposals.db",
)

_LOCK = threading.Lock()


class ProposalStore:
    """Thread-safe SQLite-backed store for action proposals and atomic consumption."""

    def __init__(self, db_path: Optional[str] = None):
        self.db_path = db_path or os.getenv("AEGIS_PROPOSAL_DB_PATH", _DEFAULT_DB_PATH)
        self._init_db()

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        conn = sqlite3.connect(self.db_path, timeout=10, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        try:
            yield conn
        finally:
            conn.close()

    def _init_db(self) -> None:
        with _LOCK:
            with self._connect() as conn:
                conn.execute(
                    """
                    CREATE TABLE IF NOT EXISTS proposals (
                        proposal_id TEXT PRIMARY KEY,
                        idempotency_key TEXT NOT NULL UNIQUE,
                        user_id TEXT NOT NULL,
                        thread_id TEXT NOT NULL,
                        kind TEXT NOT NULL,
                        params_json TEXT NOT NULL,
                        status TEXT NOT NULL,
                        created_at REAL NOT NULL,
                        expires_at REAL NOT NULL,
                        consumed_at REAL,
                        result_json TEXT
                    )
                    """
                )
                conn.commit()

    def create_proposal(
        self,
        *,
        user_id: str,
        thread_id: str,
        kind: str,
        params: Dict[str, Any],
        ttl_seconds: Optional[int] = None,
    ) -> Dict[str, Any]:
        """Create and persist a new unique proposal bound to user_id and thread_id."""
        uid = str(user_id or "").strip()
        tid = str(thread_id or "").strip()
        if not uid:
            raise ValueError("Authenticated user_id is required to create a proposal.")

        now = time.time()
        ttl = DEFAULT_PROPOSAL_TTL_SECONDS if ttl_seconds is None else int(ttl_seconds)
        proposal_id = f"prop_{uuid.uuid4().hex}"
        idempotency_key = f"aegis_{proposal_id}"
        expires_at = now + ttl

        with _LOCK:
            with self._connect() as conn:
                conn.execute(
                    """
                    INSERT INTO proposals (
                        proposal_id, idempotency_key, user_id, thread_id,
                        kind, params_json, status, created_at, expires_at
                    ) VALUES (?, ?, ?, ?, ?, ?, 'PENDING', ?, ?)
                    """,
                    (
                        proposal_id,
                        idempotency_key,
                        uid,
                        tid,
                        str(kind or ""),
                        json.dumps(params or {}, sort_keys=True, default=str),
                        now,
                        expires_at,
                    ),
                )
                conn.commit()

        return {
            "proposal_id": proposal_id,
            "action_id": proposal_id,
            "idempotency_key": idempotency_key,
            "user_id": uid,
            "thread_id": tid,
            "kind": kind,
            "params": params or {},
            "created_at": now,
            "expires_at": expires_at,
        }

    def consume_proposal(
        self,
        *,
        proposal_id: str,
        user_id: str,
        thread_id: str = "",
    ) -> Tuple[bool, Optional[Dict[str, Any]], str]:
        """
        Atomically consume a PENDING proposal.

        Returns (ok, proposal_dict_or_none, error_code).
        At most ONE concurrent caller can succeed for a given proposal_id.
        """
        pid = str(proposal_id or "").strip()
        uid = str(user_id or "").strip()
        tid = str(thread_id or "").strip()
        if not pid:
            return False, None, "PROPOSAL_NOT_FOUND"
        if not uid:
            return False, None, "UNAUTHORIZED_PROPOSAL"

        now = time.time()
        with _LOCK:
            with self._connect() as conn:
                row = conn.execute(
                    "SELECT * FROM proposals WHERE proposal_id = ?",
                    (pid,),
                ).fetchone()

                if row is None:
                    return False, None, "PROPOSAL_NOT_FOUND"

                if str(row["user_id"]) != uid:
                    return False, None, "UNAUTHORIZED_PROPOSAL"

                if tid and row["thread_id"] and str(row["thread_id"]) != tid:
                    return False, None, "THREAD_MISMATCH"

                if row["status"] == "DISCARDED":
                    return False, None, "PROPOSAL_DISCARDED"

                if row["status"] in ("CONSUMED", "COMPLETED", "FAILED"):
                    return False, None, "PROPOSAL_ALREADY_CONSUMED"

                if row["status"] == "EXPIRED" or now >= float(row["expires_at"]):
                    conn.execute(
                        "UPDATE proposals SET status = 'EXPIRED' WHERE proposal_id = ? AND status = 'PENDING'",
                        (pid,),
                    )
                    conn.commit()
                    return False, None, "PROPOSAL_EXPIRED"

                cur = conn.execute(
                    """
                    UPDATE proposals
                    SET status = 'CONSUMED', consumed_at = ?
                    WHERE proposal_id = ? AND user_id = ? AND status = 'PENDING' AND expires_at > ?
                    """,
                    (now, pid, uid, now),
                )
                conn.commit()
                if cur.rowcount != 1:
                    return False, None, "PROPOSAL_ALREADY_CONSUMED"

                return True, {
                    "proposal_id": row["proposal_id"],
                    "idempotency_key": row["idempotency_key"],
                    "user_id": row["user_id"],
                    "thread_id": row["thread_id"],
                    "kind": row["kind"],
                    "params": json.loads(row["params_json"]),
                    "created_at": row["created_at"],
                    "expires_at": row["expires_at"],
                }, ""

    def record_result(self, proposal_id: str, result: Any, *, failed: bool = False) -> None:
        """Persist execution result for auditability."""
        status = "FAILED" if failed else "COMPLETED"
        serialized = result if isinstance(result, str) else json.dumps(result, default=str)
        with _LOCK:
            with self._connect() as conn:
                conn.execute(
                    "UPDATE proposals SET status = ?, result_json = ? WHERE proposal_id = ?",
                    (status, serialized, str(proposal_id)),
                )
                conn.commit()

    def discard_proposal(self, proposal_id: str, user_id: str) -> bool:
        """Mark a PENDING proposal as DISCARDED."""
        pid = str(proposal_id or "").strip()
        uid = str(user_id or "").strip()
        if not pid or not uid:
            return False
        with _LOCK:
            with self._connect() as conn:
                cur = conn.execute(
                    "UPDATE proposals SET status = 'DISCARDED' WHERE proposal_id = ? AND user_id = ? AND status = 'PENDING'",
                    (pid, uid),
                )
                conn.commit()
                return cur.rowcount == 1


_default_store: Optional[ProposalStore] = None


def get_proposal_store() -> ProposalStore:
    global _default_store
    if _default_store is None:
        _default_store = ProposalStore()
    return _default_store
