# Production adaptive routing

Original AEGIS source checkpoint: 938b3e86c5e488046fda34780d9d84be752c7a90 (local Git commit on ec2). The original build_graph() remains the research baseline.

The server now defaults to the adaptive graph for chat and sync chat. The router accepts only an initial, unambiguous public stock quote or single explicit-period RSI/EMA/SMA request for a ticker in top_stocks.json. It invokes the existing read-only market tool and formats verified numeric output without LLM calls. Missing, mismatched, or non-finite data fails closed. It does not claim quote freshness or market-open status.

Conversation history, pending confirmations, ambiguous or multi-step queries, portfolio/account requests, strategies, backtesting, autonomous agents and any write/transaction request go through the original graph. Original and adaptive production graphs share a checkpointer.

Rollback: set AEGIS_ADAPTIVE_ENABLED=false in the Aegis service environment and restart the service, or request mode original from the chat API. No API-key rotation is performed; GEMINI_API_KEY1 is recognized as a fallback to the original environment variable.

Verification: offline Aegis and research regressions. No live LLM or trade execution tests were launched for this change. This restricted production route is not identical to the research-only adaptive baseline; comparative production latency, accuracy and real service compatibility need separate measurement.
