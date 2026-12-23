import asyncio
import unittest
from unittest.mock import patch

from core.agent_analysis import AgentAnalysis


class TestCandles(unittest.IsolatedAsyncioTestCase):
    async def test_cache_and_closed_only(self):
        cutoff = 60000
        service = AgentAnalysis()
        with patch("core.agent_analysis.history", return_value={cutoff-i*60:100 for i in range(1,65)}) as history:
            args = (["TCS"], {"TCS":[(cutoff-60,105),(cutoff,999)]}, cutoff)
            first, second = await asyncio.gather(service.analyze(*args), service.analyze(*args))
            history.assert_called_once()
            self.assertEqual(first, second)
            self.assertEqual(first["TCS"]["price"],105)
            self.assertEqual(await service.analyze(["TCS"], {}, cutoff+60), {})
            result = await service.analyze(["TCS"], {"TCS":[(cutoff,101)]}, cutoff+60)
            self.assertEqual(result["TCS"]["price"],101)
