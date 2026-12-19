import unittest, sqlite3, tempfile
from contextlib import closing
from pathlib import Path
from unittest.mock import patch
from runners import guard_free_retry as g

class FreeGuardTest(unittest.TestCase):
    def test_request_cap_and_provider_stop(self):
        with tempfile.TemporaryDirectory() as d, patch.object(g,"DB",Path(d)/"test.db"), patch.object(g,"MAX_REQUESTS",1):
            key=g.reserve(300)
            with self.assertRaisesRegex(RuntimeError,"request/token limit"): g.reserve(300)
            with closing(sqlite3.connect(g.DB)) as db, db:
                db.execute("UPDATE details SET http=429 WHERE id=?",(key,))
            with self.assertRaisesRegex(RuntimeError,"quota/auth stop"): g.reserve(300)
    def test_token_cap(self):
        with tempfile.TemporaryDirectory() as d, patch.object(g,"DB",Path(d)/"test.db"), patch.object(g,"MAX_TOKEN_BOUND",100):
            with self.assertRaisesRegex(RuntimeError,"request/token limit"): g.reserve(303)
    def test_original_retry_plan(self):
        from runners.pilot_free_retry import plan
        self.assertEqual(len(plan()),13)
