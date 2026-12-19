"""Run manually with PostgreSQL binaries on PATH. Creates only a disposable cluster."""
import os
import secrets
import socket
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from tools.read_sql import compile_query, execute, SCHEMA
import psycopg


def check(port, secret):
    dsn = f"host=127.0.0.1 port={port} dbname=postgres password={secret} user="
    with psycopg.connect(dsn + "fixture", autocommit=True) as admin:
        admin.execute("""
            CREATE TABLE users(id int, uid text);
            INSERT INTO users VALUES(1,'alice'),(2,'bob');
            CREATE TABLE stocks(id int, symbol text);
            INSERT INTO stocks VALUES(1,'ABC');
            CREATE TABLE trades(user_id int,stock_id int,side text,quantity int,price numeric,
                                realized_pnl numeric,created_at timestamp);
            CREATE TABLE orders(user_id int,stock_id int,side text,quantity int,price numeric,
                                order_type text,updated_at timestamp);
            CREATE TABLE positions(user_id int,stock_id int,remaining_quantity int,entry_price numeric,
                                   status text,updated_at timestamp);
            CREATE TABLE wallet_accounts(user_id int,available_balance numeric,account_type text);
            CREATE TABLE wallet_transactions(user_id int,transaction_type text,reference_type text,
                                             amount numeric,balance_after numeric,created_at timestamp);
            INSERT INTO trades SELECT 1,1,'BUY',2,5,3,current_timestamp FROM generate_series(1,60);
            INSERT INTO trades VALUES(2,1,'BUY',1,12,1000,current_timestamp);
            INSERT INTO wallet_accounts VALUES(1,17,'LIVE'),(1,100,'SIM'),(2,37,'LIVE');
            INSERT INTO positions VALUES(1,1,3,10,'OPEN',now());
            INSERT INTO orders VALUES(1,1,'SELL',4,20,'LIMIT',now());
            INSERT INTO wallet_transactions VALUES(1,'DEPOSIT','DEPOSIT',8,15,now());
        """)
        admin.execute((Path(__file__).resolve().parents[1] / "analytics_role.sql").read_text())
        admin.execute(psycopg.sql.SQL("ALTER ROLE aegis_reader PASSWORD {}").format(psycopg.sql.Literal(secret)))
    os.environ["AEGIS_READ_DSN"] = dsn + "aegis_reader"
    def read(q, uid="alice"):
        return execute(uid, compile_query(q))
    for table, cols in SCHEMA.items():
        query = f"SELECT {', '.join(cols.split())} FROM {table}"
        assert read(query, "nobody") == []
        assert len(read(query)) == (50 if table == "trades" else 1)
    q = "SELECT SUM(realized_pnl) AS pnl FROM trades WHERE side='BUY'"
    assert read(q) == [{"pnl": 180}] and read(q, "bob") == [{"pnl": 1000}]
    assert read("SELECT SUM(remaining_quantity * entry_price) AS cost FROM positions WHERE status='OPEN'") == [{"cost":30}]
    assert read("SELECT available_balance FROM wallet_accounts") == [{"available_balance":17}]
    with psycopg.connect(os.environ["AEGIS_READ_DSN"], autocommit=True) as reader:
        assert reader.execute("SHOW transaction_read_only").fetchone()[0] == "on"
        assert reader.execute("SHOW statement_timeout").fetchone()[0] == "2s"
        assert not reader.execute("SELECT * FROM analytics.trades").fetchall()
        for sql in ("SELECT * FROM public.users", "DELETE FROM public.trades"):
            try:
                reader.execute(sql)
            except (psycopg.errors.InsufficientPrivilege, psycopg.errors.ReadOnlySqlTransaction):
                continue
            raise AssertionError(sql)
    print("PostgreSQL read checks passed")


if __name__ == "__main__":
    with TemporaryDirectory() as tmp:
        root = Path(tmp)
        data = root / "data"
        secret = secrets.token_hex(24)
        password = root / "password"
        password.write_text(secret)
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        subprocess.run(["initdb", "-D", data, "-U", "fixture", "-A", "scram-sha-256",
                        "--pwfile", password, "-E", "UTF8", "--locale=C"], check=True)
        ctl = ["pg_ctl", "-D", data, "-w"]
        subprocess.run([*ctl, "-l", root / "log", "-o", f"-h 127.0.0.1 -p {port}", "start"], check=True)
        try:
            check(port, secret)
            if "--orders" in sys.argv:
                script = Path(__file__).resolve().parents[2] / "OrderExecution/tests/queuedOrders.mjs"
                subprocess.run(["node", "--experimental-test-module-mocks", script], check=True,
                               env={**os.environ, "FIXTURE_PORT": str(port), "FIXTURE_PASSWORD": secret})
        finally:
            subprocess.run([*ctl, "stop", "-m", "fast"], check=True)
