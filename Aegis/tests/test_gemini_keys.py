import os
import sys
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from collections import Counter
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from models import llm_factory as factory


class GeminiKeys(unittest.TestCase):
    def test_rotation_concurrent_and_deduplication(self):
        env = {f"GEMINI_API_KEY{i}": f"fixture-{i}" for i in range(1, 5)}
        env["GOOGLE_API_KEY"] = "fixture-1"
        with patch.dict(os.environ, env, clear=True):
            with ThreadPoolExecutor(max_workers=8) as pool:
                keys = list(pool.map(lambda _: factory.next_gemini_key(), range(80)))
            self.assertEqual(Counter(keys), {f"fixture-{i}": 20 for i in range(1, 5)})

    def test_preserves_model_and_does_not_failover(self):
        with patch.dict(os.environ, {"GEMINI_API_KEY1": "fixture"}, clear=True), \
                patch.object(factory, "ChatGoogleGenerativeAI", side_effect=RuntimeError("quota")) as client:
            with self.assertRaises(RuntimeError):
                factory.get_llm(model="gemini-fixture")
            client.assert_called_once_with(model="gemini-fixture", temperature=0.1, api_key="fixture")

    def test_groq_does_not_consume_gemini_key(self):
        with patch.dict(os.environ, {"GROQ_API_KEY": "fixture"}, clear=True), \
                patch.object(factory, "next_gemini_key") as choose, patch.object(factory, "ChatGroq"):
            factory.get_llm(model="openai/gpt-oss-120b")
            choose.assert_not_called()
