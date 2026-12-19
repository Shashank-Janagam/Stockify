import unittest
from baselines.adaptive import route, ReadOnly
from fixtures.tool_registry import SyntheticToolSuite

class AdaptiveTests(unittest.TestCase):
    def test_routes(self):
        for text,expected in [("Fetch the live price and daily percentage change for TCS.","quote"),("Show my cash balance","balance"),("Explain RSI for INFY","single"),("Buy TCS","graph"),("Quote for UNKNOWN","graph"),("Compare TCS and INFY","graph"),("Sell TCS if RSI rises","graph"),("Show my balance and buy TCS","graph")]:
            self.assertEqual(route([dict(role="user",content=text)])[0],expected,text)
        self.assertEqual(route([{},{}])[0],"graph")
    def test_no_write_tools(self):
        names=ReadOnly(SyntheticToolSuite(None,"test")).get_tools_map()
        self.assertIn("get_stock_quote",names)
        self.assertFalse(set(names)&{"buy_stock","sell_stock","prepare_order_panel"})
