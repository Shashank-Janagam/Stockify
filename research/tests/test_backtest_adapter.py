import unittest, json
from baselines.aegis_runner import fixture_backtest
from fixtures.tool_registry import SyntheticToolSuite
from datasets.generate_dataset import build_dataset

class AdapterTests(unittest.TestCase):
    def test_ten_symbols(self):
        tasks = [t for t in build_dataset().tasks if t.task_id.startswith("SB-")]
        self.assertEqual(len(tasks),10)
        suite = SyntheticToolSuite(None,"offline")
        for task in tasks:
            with self.subTest(task=task.task_id):
                result = json.loads(fixture_backtest(suite,task.turns[0]["content"],period="1y",interval="1d"))
                self.assertEqual(result["symbol"],task.expected_tools[0].args["symbol"]+".NS")
    def test_no_silent_defaults(self):
        suite = SyntheticToolSuite(None,"offline")
        for text in ("RSI UNKNOWN", "RSI TCS INFY", "MACD TCS"):
            self.assertIn("error",json.loads(fixture_backtest(suite,text)))
        self.assertIn("error",json.loads(fixture_backtest(suite,"RSI TCS",interval="5m")))
