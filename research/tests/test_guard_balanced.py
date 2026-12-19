import tempfile, sqlite3, unittest, time
from pathlib import Path
from contextlib import closing
from unittest.mock import patch
from collections import Counter
from runners import guard_balanced as g
from runners.pilot_balanced import plan
class BalancedGuardTests(unittest.TestCase):
    def test_plan(self):
        jobs=plan()
        self.assertEqual(len(jobs),40)
        self.assertEqual(set(Counter((slot,r["configuration"]) for slot,r in jobs).values()),{5})
        task_slots={}
        for slot,r in jobs:
            task_slots.setdefault(r["task_id"],set()).add(slot)
        self.assertTrue(all(len(s)==1 for s in task_slots.values()))
    def test_usage_releases_reservation_and_429_stops(self):
        with tempfile.TemporaryDirectory() as d, patch.object(g,"DB",Path(d)/"test.db"), patch.object(g,"MAX_TOKEN_BOUND",100):
            key=g.reserve(240)
            with self.assertRaisesRegex(RuntimeError,"token limit"):g.reserve(240)
            with closing(sqlite3.connect(g.DB)) as db,db:
                db.execute("UPDATE details SET state='usage',total=10,http=200 WHERE id=?",(key,))
                db.execute("UPDATE pacing SET at=?",(time.time()-60,))
            other=g.reserve(240)
            with closing(sqlite3.connect(g.DB)) as db,db:
                db.execute("UPDATE details SET http=429 WHERE id=?",(other,))
            with self.assertRaisesRegex(RuntimeError,"quota/auth"):g.reserve(1)

    def test_acknowledged_quota_does_not_ignore_new_quota(self):
        with tempfile.TemporaryDirectory() as d, patch.object(g,"DB",Path(d)/"test.db"):
            first=g.reserve(120)
            with closing(sqlite3.connect(g.DB)) as db,db:
                db.execute("UPDATE details SET http=429 WHERE id=?",(first,))
                db.execute("UPDATE pacing SET at=?",(time.time()-60,))
            with patch.dict("os.environ",{"PAPERBULL_ACK_429_ID":str(first)}):
                second=g.reserve(120)
                with closing(sqlite3.connect(g.DB)) as db,db:
                    db.execute("UPDATE details SET http=429 WHERE id=?",(second,))
                with self.assertRaisesRegex(RuntimeError,"quota/auth"):g.reserve(120)
