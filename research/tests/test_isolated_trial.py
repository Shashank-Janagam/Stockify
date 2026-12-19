import time, unittest
from runners.isolated_trial import await_worker

def sleeper(pipe):
    pipe.send(("progress", {"calls": 1}))
    time.sleep(30)
    pipe.send(("result", "unexpected"))

def finisher(pipe):
    pipe.send(("result", {"ok": True}))

class TestIsolatedDeadline(unittest.TestCase):
    def test_real_deadline_and_partial_usage(self):
        start = time.monotonic()
        status, data = await_worker(sleeper, (), 3)
        self.assertEqual(status, "timeout")
        self.assertEqual(data.get("calls"),1)
        self.assertLess(time.monotonic()-start, 8)
    def test_completed_result(self):
        status, data = await_worker(finisher, (), 10)
        self.assertEqual(status,"ok")
        self.assertEqual(data,{"ok":True})

    def test_isolated_mock_trial(self):
        from datasets.generate_dataset import build_dataset
        from runners.isolated_trial import run_isolated_trial
        task = build_dataset().tasks[0]
        trace = run_isolated_trial("baseline_a_standalone", task, 1, "gemini-3.5-flash-lite",
            0.1, 43, 15, True, "test::mock::rep1")
        self.assertEqual(trace.status,"ok")
        self.assertEqual(trace.trial_uid,"test::mock::rep1")
        self.assertIn("not have access",trace.response_text)
