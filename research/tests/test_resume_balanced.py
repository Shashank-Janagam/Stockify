import json, unittest
from runners.resume_balanced import pending_jobs
class ResumeTests(unittest.TestCase):
    def test_pending_and_duplicate(self):
        j=[("A",{"trial_uid":"one"}),("B",{"trial_uid":"two"})]
        raw=(json.dumps({"trial_uid":"one","extra":{"account_slot":"A"}})+"\n").encode()
        self.assertEqual(pending_jobs(raw,j),j[1:])
        with self.assertRaises(ValueError):pending_jobs(raw+raw,j)
        with self.assertRaises(ValueError):pending_jobs(raw[:-1],j)
    def test_reject_changed_account(self):
        raw=(json.dumps({"trial_uid":"one","extra":{"account_slot":"B"}})+"\n").encode()
        with self.assertRaises(ValueError):pending_jobs(raw,[("A",{"trial_uid":"one"})])
