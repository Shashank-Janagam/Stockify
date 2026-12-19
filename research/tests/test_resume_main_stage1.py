import json,unittest
from runners.resume_main_stage1 import validate_pending
class ResumeMainTests(unittest.TestCase):
    def test_checkpoint_integrity(self):
        j={"trial_uid":"u","task_id":"t","configuration":"c","seed":43,"account_slot":"A"}
        r={**j,"extra":{"account_slot":"A"}}
        raw=(json.dumps(r)+"\n").encode()
        self.assertEqual(validate_pending(raw,[j]),([],{"u"}))
        with self.assertRaises(ValueError):validate_pending(raw+raw,[j])
        with self.assertRaises(ValueError):validate_pending(raw[:-1],[j])
        r["extra"]["account_slot"]="B"
        with self.assertRaises(ValueError):validate_pending((json.dumps(r)+"\n").encode(),[j])
