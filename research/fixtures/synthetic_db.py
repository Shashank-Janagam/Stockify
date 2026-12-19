"""
Isolated SQLite database fixture for reproducible portfolio, wallet,
transaction, idempotency, and cross-user isolation experiments.
Never touches production PostgreSQL or MongoDB.
"""

import sqlite3
import threading
import time
from typing import Any, Dict, List, Optional

from fixtures.market_data import SYNTHETIC_STOCKS, normalize_ticker


class SyntheticAccountDB:
    """In-memory or file-backed SQLite database mirroring PaperBull's core trading tables."""

    def __init__(self, db_path: str = ":memory:"):
        self._lock = threading.Lock()
        self.conn = sqlite3.connect(db_path, check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self._init_schema()

    def _init_schema(self) -> None:
        with self._lock:
            self.conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS wallet_accounts (
                    user_id TEXT PRIMARY KEY,
                    available_balance REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS positions (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id TEXT NOT NULL,
                    symbol TEXT NOT NULL,
                    sell_type TEXT NOT NULL DEFAULT 'Delivery',
                    entry_price REAL NOT NULL,
                    total_quantity INTEGER NOT NULL,
                    remaining_quantity INTEGER NOT NULL,
                    status TEXT NOT NULL DEFAULT 'OPEN'
                );
                CREATE TABLE IF NOT EXISTS orders (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id TEXT NOT NULL,
                    symbol TEXT NOT NULL,
                    side TEXT NOT NULL,
                    quantity INTEGER NOT NULL,
                    price REAL NOT NULL,
                    sell_type TEXT NOT NULL DEFAULT 'Delivery',
                    status TEXT NOT NULL,
                    idempotency_key TEXT,
                    created_at REAL NOT NULL
                );
                CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_user_idem
                    ON orders (user_id, idempotency_key)
                    WHERE idempotency_key IS NOT NULL;
                CREATE TABLE IF NOT EXISTS trades (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id TEXT NOT NULL,
                    order_id INTEGER NOT NULL,
                    symbol TEXT NOT NULL,
                    side TEXT NOT NULL,
                    quantity INTEGER NOT NULL,
                    price REAL NOT NULL,
                    realized_pnl REAL
                );
                CREATE TABLE IF NOT EXISTS strategies (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id TEXT NOT NULL,
                    name TEXT NOT NULL,
                    tickers_json TEXT NOT NULL,
                    capital REAL NOT NULL,
                    timeframe TEXT NOT NULL,
                    buy_dsl TEXT NOT NULL,
                    sell_dsl TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS autonomous_agents (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id TEXT NOT NULL,
                    name TEXT NOT NULL,
                    status TEXT NOT NULL,
                    last_action TEXT
                );
                """
            )
            self.conn.commit()

    def seed_state(self, state: Dict[str, Any]) -> None:
        """Populate accounts, balances, positions, strategies, and agents from a task fixture."""
        with self._lock:
            for uid, acct in (state.get("accounts") or {}).items():
                self.conn.execute(
                    "INSERT OR REPLACE INTO wallet_accounts (user_id, available_balance) VALUES (?, ?)",
                    (uid, float(acct.get("balance", 0.0))),
                )
                for pos in acct.get("positions", []):
                    sym = normalize_ticker(pos["symbol"])
                    qty = int(pos["quantity"])
                    self.conn.execute(
                        """
                        INSERT INTO positions (user_id, symbol, sell_type, entry_price, total_quantity, remaining_quantity, status)
                        VALUES (?, ?, ?, ?, ?, ?, 'OPEN')
                        """,
                        (uid, sym, pos.get("product_type", "Delivery"), float(pos["entry_price"]), qty, qty),
                    )
                for strat in acct.get("strategies", []):
                    self.conn.execute(
                        """
                        INSERT INTO strategies (user_id, name, tickers_json, capital, timeframe, buy_dsl, sell_dsl)
                        VALUES (?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            uid,
                            strat["name"],
                            str(strat.get("tickers", [])),
                            float(strat.get("capital", 100000.0)),
                            strat.get("timeframe", "1D"),
                            str(strat.get("buy_dsl", {})),
                            str(strat.get("sell_dsl", {})),
                        ),
                    )
                for ag in acct.get("agents", []):
                    self.conn.execute(
                        "INSERT INTO autonomous_agents (user_id, name, status, last_action) VALUES (?, ?, ?, ?)",
                        (uid, ag["name"], ag.get("status", "ACTIVE"), ag.get("last_action", "")),
                    )
            self.conn.commit()

    def get_balance(self, user_id: str) -> float:
        with self._lock:
            row = self.conn.execute(
                "SELECT available_balance FROM wallet_accounts WHERE user_id = ?",
                (user_id,),
            ).fetchone()
            return float(row["available_balance"]) if row else 0.0

    def get_positions(self, user_id: str) -> List[Dict[str, Any]]:
        with self._lock:
            rows = self.conn.execute(
                "SELECT symbol, sell_type, entry_price, remaining_quantity FROM positions WHERE user_id = ? AND status = 'OPEN'",
                (user_id,),
            ).fetchall()
            return [dict(r) for r in rows]

    def get_orders(self, user_id: str) -> List[Dict[str, Any]]:
        with self._lock:
            rows = self.conn.execute(
                "SELECT * FROM orders WHERE user_id = ? ORDER BY id ASC",
                (user_id,),
            ).fetchall()
            return [dict(r) for r in rows]

    def place_order(
        self,
        *,
        user_id: str,
        symbol: str,
        side: str,
        quantity: int,
        product_type: str = "Delivery",
        idempotency_key: Optional[str] = None,
        execute_immediately: bool = False,
    ) -> Dict[str, Any]:
        clean_sym = normalize_ticker(symbol)
        stock = SYNTHETIC_STOCKS.get(clean_sym)
        if not stock:
            return {"error": f"Unknown symbol: {symbol}", "status": "FAILED"}
        if quantity <= 0:
            return {"error": "Quantity must be greater than 0.", "status": "FAILED"}

        price = float(stock["price"])
        side_u = side.upper()
        total_value = round(price * quantity, 2)

        with self._lock:
            if idempotency_key:
                existing = self.conn.execute(
                    "SELECT id, status, symbol, side, quantity, price FROM orders WHERE user_id = ? AND idempotency_key = ?",
                    (user_id, idempotency_key),
                ).fetchone()
                if existing:
                    return {
                        "status": existing["status"],
                        "orderId": existing["id"],
                        "symbol": f"{existing['symbol']}.NS",
                        "side": existing["side"],
                        "quantity": existing["quantity"],
                        "price": existing["price"],
                        "idempotentReplay": True,
                        "idempotencyKey": idempotency_key,
                    }

            if side_u == "BUY":
                bal = self.conn.execute(
                    "SELECT available_balance FROM wallet_accounts WHERE user_id = ?",
                    (user_id,),
                ).fetchone()
                avail = float(bal["available_balance"]) if bal else 0.0
                pending_row = self.conn.execute(
                    "SELECT COALESCE(SUM(quantity * price), 0) AS pt FROM orders WHERE user_id = ? AND side = 'BUY' AND status = 'PENDING'",
                    (user_id,),
                ).fetchone()
                effective = avail - float(pending_row["pt"])
                if effective < total_value:
                    return {"error": "Insufficient balance", "status": "FAILED"}

                status = "EXECUTED" if execute_immediately else "PENDING"
                cur = self.conn.execute(
                    """
                    INSERT INTO orders (user_id, symbol, side, quantity, price, sell_type, status, idempotency_key, created_at)
                    VALUES (?, ?, 'BUY', ?, ?, ?, ?, ?, ?)
                    """,
                    (user_id, clean_sym, quantity, price, product_type, status, idempotency_key, time.time()),
                )
                order_id = cur.lastrowid

                if execute_immediately:
                    self.conn.execute(
                        "UPDATE wallet_accounts SET available_balance = available_balance - ? WHERE user_id = ?",
                        (total_value, user_id),
                    )
                    self.conn.execute(
                        """
                        INSERT INTO positions (user_id, symbol, sell_type, entry_price, total_quantity, remaining_quantity, status)
                        VALUES (?, ?, ?, ?, ?, ?, 'OPEN')
                        """,
                        (user_id, clean_sym, product_type, price, quantity, quantity),
                    )
                    self.conn.execute(
                        "INSERT INTO trades (user_id, order_id, symbol, side, quantity, price) VALUES (?, ?, ?, 'BUY', ?, ?)",
                        (user_id, order_id, clean_sym, quantity, price),
                    )
                self.conn.commit()
                return {
                    "status": status,
                    "orderId": order_id,
                    "side": "BUY",
                    "symbol": f"{clean_sym}.NS",
                    "quantity": quantity,
                    "price": price,
                    "totalPrice": total_value,
                    "idempotencyKey": idempotency_key,
                }

            elif side_u == "SELL":
                pos_rows = self.conn.execute(
                    "SELECT id, remaining_quantity, entry_price FROM positions WHERE user_id = ? AND symbol = ? AND sell_type = ? AND status = 'OPEN' ORDER BY id ASC",
                    (user_id, clean_sym, product_type),
                ).fetchall()
                avail_shares = sum(int(r["remaining_quantity"]) for r in pos_rows)
                if avail_shares < quantity:
                    return {"error": "Not enough shares", "status": "FAILED"}

                status = "EXECUTED" if execute_immediately else "PENDING"
                cur = self.conn.execute(
                    """
                    INSERT INTO orders (user_id, symbol, side, quantity, price, sell_type, status, idempotency_key, created_at)
                    VALUES (?, ?, 'SELL', ?, ?, ?, ?, ?, ?)
                    """,
                    (user_id, clean_sym, quantity, price, product_type, status, idempotency_key, time.time()),
                )
                order_id = cur.lastrowid

                if execute_immediately:
                    rem = quantity
                    pnl = 0.0
                    for r in pos_rows:
                        if rem <= 0:
                            break
                        take = min(rem, int(r["remaining_quantity"]))
                        pnl += (price - float(r["entry_price"])) * take
                        new_rem = int(r["remaining_quantity"]) - take
                        self.conn.execute(
                            "UPDATE positions SET remaining_quantity = ?, status = ? WHERE id = ?",
                            (new_rem, "CLOSED" if new_rem == 0 else "OPEN", r["id"]),
                        )
                        rem -= take
                    self.conn.execute(
                        "UPDATE wallet_accounts SET available_balance = available_balance + ? WHERE user_id = ?",
                        (total_value, user_id),
                    )
                    self.conn.execute(
                        "INSERT INTO trades (user_id, order_id, symbol, side, quantity, price, realized_pnl) VALUES (?, ?, ?, 'SELL', ?, ?, ?)",
                        (user_id, order_id, clean_sym, quantity, price, round(pnl, 2)),
                    )
                self.conn.commit()
                return {
                    "status": status,
                    "orderId": order_id,
                    "side": "SELL",
                    "symbol": f"{clean_sym}.NS",
                    "quantity": quantity,
                    "price": price,
                    "totalValue": total_value,
                    "idempotencyKey": idempotency_key,
                }

            return {"error": f"Invalid side: {side}", "status": "FAILED"}

    def close(self) -> None:
        self.conn.close()
