# Paper order execution

Run one limit monitor alongside the order worker. Both use the existing
`DATABASE_URL`, `REDIS_URL` and `KAFKA_BROKERS` configuration. Use the same database,
Redis and Kafka cluster as the API. The monitor uses two Redis connections.

From the repository root, start each process in a separate terminal.

```sh
npm --prefix OrderExecution start
npm --prefix OrderExecution run monitor
```

With Docker Compose, use `docker compose up -d --build order-execution limit-monitor`.
Restart the updated API as well when migrating from an in-process matcher.
Use a single monitor instance to avoid duplicate queue traffic.

## Matching

- The API saves a pending limit or cancels it, then publishes its ID on
  `LIMIT_CHANGED`. The monitor batches changed IDs and reloads their saved state.
- The monitor requests only stocks with pending limits. It reads Upstox instrument
  channels and simulator ticker channels, using `Upstox-Backend/subscriptions.json`
  for NSE mappings. Rebuild the image after changing the mappings.
- Each stock has a max-heap for buys and a min-heap for sells. A price between
  the two best limits needs at most two comparisons. Matching k price-eligible
  orders costs O(1 + k log n) for n orders on the stock. A delayed tick cannot
  trigger a newer order. Removal by ID costs O(log n).
- Matches go to Kafka. The worker locks and checks the saved order, quote,
  wallet and holdings before filling. Pending matches stay out of the heaps
  until rechecked after 15 seconds, or one second after a failed queue send.
- Startup, subscriber reconnection and a one-minute recovery sweep reconcile
  pending limits with PostgreSQL. Intraday limits expire at 15:15 IST.
  No order query runs on an ordinary price tick.
- A fresh Redis feed is required. The monitor does not poll another price source.
  Restart recovery uses the latest available quote and cannot replay every
  crossing missed during downtime.

Run the offline matcher tests with `node --test OrderExecution/tests/limitBook.mjs`.
The PostgreSQL integration test in `tests/limits.mjs` requires a disposable empty
fixture database and Node's experimental module mocks. Never point it at application data.
