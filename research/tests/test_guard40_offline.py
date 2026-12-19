import unittest, subprocess, sys, tempfile, sqlite3
from pathlib import Path
from unittest.mock import patch
from runners import guard40 as g

class GuardTests(unittest.TestCase):
    def test_windows_loop_and_service_denial(self):
        subprocess.run([sys.executable,"-c", """
import asyncio,socket
from runners.guard40 import install
install()
asyncio.run(asyncio.sleep(0))
with socket.socket() as s:
    try: s.connect(("127.0.0.1",4000))
    except RuntimeError as e: assert "ISOLATION_VIOLATION" in str(e)
    else: raise AssertionError("Local service allowed")
"""],check=True,timeout=10)
    def test_budget_and_usage(self):
        with tempfile.TemporaryDirectory() as d, patch.object(g,"DB",Path(d)/"test.db"):
            key=g.reserve(1000)
            g.annotate(key,"usage",200,100,110)
            other=g.reserve(2000)
            g.annotate(other,"http_error",429)
            with self.assertRaises(RuntimeError): g.reserve(g.LIMIT-2549)
            with sqlite3.connect(g.DB) as db:
                self.assertEqual(db.execute("select sum(cost),sum(settled) from calls").fetchone(),(2550,1))
                self.assertEqual(db.execute("select state,http from details where id=?",(other,)).fetchone(),("http_error",429))
            db.close()
