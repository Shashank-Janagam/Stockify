import unittest, collections, tempfile, os, sqlite3
from pathlib import Path
from contextlib import closing
from unittest.mock import patch
from runners.main_stage1 import plan
from runners import guard_main as g
class MainPlanTests(unittest.TestCase):
    def test_plan(self):
        m,jobs=plan()
        self.assertEqual(len(jobs),100)
        self.assertEqual(set(collections.Counter(j["configuration"] for j in jobs).values()),{25})
        by_task=collections.defaultdict(set)
        for j in jobs:by_task[j["task_id"]].add(j["account_slot"])
        self.assertTrue(all(len(s)==1 for s in by_task.values()))
        self.assertFalse(set(by_task)&set(m["excluded_pilot_ids"]))
        self.assertEqual(sorted(collections.Counter(j["account_slot"] for j in jobs).values()),[32,32,36])
    def test_per_account_limit(self):
        with tempfile.TemporaryDirectory() as d, patch.object(g,"DB",Path(d)/"test.db"),patch.object(g,"MAX_ACCOUNT_REQUESTS",1),patch.dict(os.environ,{"PAPERBULL_ACCOUNT_SLOT":"A"}):
            g.reserve(120)
            with self.assertRaisesRegex(RuntimeError,"account request limit"):g.reserve(120)
