# Adaptive account analytics

This feature stays off until AEGIS_READ_DSN is set. The existing graph handles
pending confirmations and actions. The Adaptive graph keeps the original market
shortcuts and adds a read-only account branch before intent parsing. Standalone
account summaries call existing tools. Complex reads use one structured model
call with the latest question and a short schema. Only independent reads can
run together. They use separate transactions and may see different snapshots.

The compiler accepts a single view per SELECT. The views resolve stock symbols
and account ownership. Aggregates, arithmetic, grouping, date buckets, comparisons
and ordering are supported. Cross-view joins, arbitrary functions, writes, raw
user identifiers and multi-statement SQL are unavailable. Return an empty batch
for unsupported requests to resume ordinary intent handling. Invalid SQL and
execution errors end the read without invoking a specialist. Results are bounded
to 50 rows per query and 24,000 rendered characters per reply. SQL has a two
second statement timeout and three second connection timeout per host.

## Enable in a controlled environment

1. Install Aegis/requirements.txt. Compare analytics_role.sql against the target
   schema and run it once as a trusted administrator in a staging database first.
   Give aegis_reader a unique secret through the database secret manager.
   Check for inherited PUBLIC privileges on existing objects and revoke excessive
   grants before rollout. Use a separate service credential for analytics only.
2. Configure the same high-entropy AEGIS_CHAT_KEY (at least 32 ASCII characters)
   on Node and Python. Configure AEGIS_READ_DSN only on Python with the
   aegis_reader role, a single PostgreSQL host and verified TLS for remote
   connections. There is no fallback to DATABASE_URL. Keep secrets out of Git.
3. Restart both services together. Use the authenticated Node chat route.
   Both Python chat endpoints require the internal key when SQL is enabled.
   Only verified Firebase requests can use the proxy with the key configured.
   Scope checkpoints by UID and thread. Finish pending approvals before changing
   modes because the checkpoint namespace changes. Unset both variables and
   restart both services to roll back.
4. Restrict Python and internal service traffic to a trusted network with TLS.
   Strip development authentication headers and block body bypass flags at public
   ingress. Existing internal tools use the backend's development header path.
   The database trusts the service to set the transaction-local UID. Anyone with
   the reader password could set that value independently. Never distribute it
   to clients or expose a raw SQL endpoint.

## Local checks

Run from Aegis with the normal development dependencies. No research runner
or production database is required.

- `python -B -m unittest discover -s tests -p "test_*.py"`
- `python -B tests/isolated_postgres.py` with initdb and pg_ctl on PATH
- `python -B bench_reads.py` with tiktoken installed and cl100k_base cached

The benchmark runs the same graph with the feature disabled and enabled.
It replays a wallet balance, realized PnL sum and profitable trade count ten
times each after warm-up. The baseline gets a scripted correct specialist
and answer. The hybrid gets scripted SQL executed on local SQLite fixtures.
The separate disposable PostgreSQL test verifies database behavior. Timings
include local graph and fixture execution only. Content tokens count scripted
inputs and outputs, excluding tool schemas, provider framing and hidden reasoning.
Repeated fixtures test execution consistency and cannot establish natural
language accuracy or billable usage.

### Offline results on 2026-12-17

| Metric | Adaptive baseline | Hybrid |
|---|---:|---:|
| Median local latency, first paired run | 31.90 ms | 34.00 ms |
| Median local latency, repeat | 57.06 ms | 24.13 ms |
| Mean estimated content tokens per request | 3,905 | 168 |
| Scripted model invocations in repeat | 120 | 20 |
| Exact fixture matches in repeat | 30/30 | 30/30 |

The standalone pre-change baseline measured 30.24 ms median and 3,905 tokens.
The repeat used exact value checks and counted scripted invocations. Timing
varied enough that the direction of the latency change was inconsistent.
