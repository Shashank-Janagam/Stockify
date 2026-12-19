# Adaptive delivery orders

The optional queue path accepts an explicit single NSE delivery market order
such as `buy 2 shares of TCS` or `sell 3 TCS.NS`. AEGIS checks the known symbol,
positive wallet balance for purchases or aggregate open quantity for sales.
Those checks are indicative. Only the worker knows the fill price and eligible
delivery positions. The signed path always requires a separate yes or confirm.
No or cancel discards the proposal. An ambiguous reply leaves it pending.

Other phrasings, stop losses, intraday requests, automated strategies and the
original graph retain their existing routes. The authenticated Node chat proxy
is still required. Deposits and withdrawals are unchanged.

## Staging setup

1. Use a private Kafka cluster and provision the topic `orders.aegis.v1` with
   one partition. Restrict the producer to writing this topic only. Restrict
   legacy order topics to trusted producers. The local client uses plaintext
   Kafka, so keep it on loopback or an isolated test network.
2. Install Aegis/requirements.txt. Configure KAFKA_BROKERS on both services
   and a distinct random AEGIS_ORDER_SIGNING_KEY (at least 32 characters)
   shared only between AEGIS and OrderExecution. Retain AEGIS_CHAT_KEY and
   AEGIS_READ_DSN for proxy authentication and preliminary reads.
3. The worker needs the existing unique partial orders index on
   (user_id, idempotency_key) where idempotency_key is not null, registered
   .NS stocks, the live wallet, and Upstox Redis snapshots. Configure
   AEGIS_TRADING_DATES as comma-separated authorized ISO session dates and
   AEGIS_TRADABLE_SYMBOLS as comma-separated approved .NS symbols, without spaces.
   Use only regular sessions. The worker enforces 09:15 to before 15:30 IST.
   Maintain the date and symbol lists as exchange restrictions change.
4. Set AEGIS_QUEUE_ORDERS=1 on the worker and start it first. Verify subscription,
   then enable the same flag on AEGIS and restart it. To disable, turn off the
   producer first and drain the topic before stopping the consumer.

The producer signs the consumed proposal with HMAC-SHA256. Kafka acknowledgment
means pending. A delivery timeout is uncertain and never triggers HTTP fallback.
Check order history before retrying. The worker stores the proposal key with a
q1: prefix, checks the signed lifetime (60 seconds maximum), rejects stale quotes,
and locks the order and relevant account rows in the execution transaction.
Notifications are separate from the database commit. A process crash can leave
a committed trade without a notification. Use the database as the source of truth.

## Offline checks

From Aegis, run `python -B -m unittest discover -s tests` and
`python -B tests/isolated_postgres.py --orders`. The latter requires PostgreSQL
binaries on PATH, Node 22 with module mocks, and OrderExecution dependencies.
It starts a temporary cluster with synthetic accounts and mocked Redis/prices.
