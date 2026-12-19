"""Production adaptive graph shares the original conversation checkpoint store."""
from graphs.builder import build_graph
from graphs.market_graph import market_graph

adaptive_graph = build_graph(checkpointer=market_graph.checkpointer, adaptive=True)
