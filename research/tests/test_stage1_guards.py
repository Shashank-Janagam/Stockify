import unittest
from baselines.aegis_runner import allowed_provider_url
from evaluators.metrics import _has_contradictory_unavailability as conflict
from runners.run_benchmark import run_experiment, rescore_traces

class GuardTests(unittest.TestCase):
    def test_provider(self):
        host="generativelanguage.googleapis.com"
        self.assertTrue(allowed_provider_url("https://"+host+"/v1","gemini"))
        for url in ("http://localhost:4000","https://"+host+".example.org","https://"+host+":8000"):
            self.assertFalse(allowed_provider_url(url,"gemini"))
    def test_auth(self):
        with self.assertRaises(RuntimeError):
            run_experiment(dict(use_mock_llm=False,require_cost_authorization=False,configurations=[]))
    def test_archive(self):
        with self.assertRaises(ValueError):
            run_experiment(dict(use_mock_llm=True,output_dir="results/live_pilot"))
        with self.assertRaises(ValueError):
            rescore_traces("results/live_pilot/raw_traces.jsonl","unused","results/live_pilot")
    def test_grounding(self):
        calls=[dict(name="get_company_fundamental_data",output={"eps":50.61,"pe":24.5})]
        self.assertTrue(conflict("eps is 99",calls))
        self.assertTrue(conflict("eps is unavailable",calls))
        self.assertFalse(conflict("eps is 50.61. revenue is unavailable",calls))
