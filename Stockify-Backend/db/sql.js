import pkg from "pg";
const { Pool } = pkg;

// Create connection pool with keep-alive and error resilience
export const db = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: {
    rejectUnauthorized: false
  },
  max: 20,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});

db.on("error", (err) => {
  console.warn("⚠️ [Postgres Pool] Idle client connection reset/dropped:", err.message);
});

// Run one-time timestamp normalization for trades stored in UTC
async function normalizeISTTimestamps() {
  try {
    await db.query(`
      UPDATE orders
      SET 
        created_at = created_at + INTERVAL '5 hours 30 minutes',
        updated_at = updated_at + INTERVAL '5 hours 30 minutes',
        executed_at = CASE WHEN executed_at IS NOT NULL THEN executed_at + INTERVAL '5 hours 30 minutes' ELSE NULL END
      WHERE (created_at::text LIKE '2026-11-23 07:%' OR created_at::text LIKE '2026-11-23 09:%');

      UPDATE trades
      SET 
        created_at = created_at + INTERVAL '5 hours 30 minutes'
      WHERE (created_at::text LIKE '2026-11-23 07:%' OR created_at::text LIKE '2026-11-23 09:%');

      UPDATE wallet_transactions
      SET 
        created_at = created_at + INTERVAL '5 hours 30 minutes'
      WHERE (created_at::text LIKE '2026-11-23 07:%' OR created_at::text LIKE '2026-11-23 09:%');
    `);
    console.log("✅ IST timestamp normalization verified.");
  } catch (err) {
    // Non-fatal if tables don't exist yet or query fails
    console.warn("Timestamp normalization info:", err.message);
  }
}

normalizeISTTimestamps().catch(() => {});

async function ensureOrderIdempotencySchema() {
  try {
    await db.query(`
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_user_idempotency_key
        ON orders (user_id, idempotency_key)
        WHERE idempotency_key IS NOT NULL;
    `);
    console.log("✅ Order idempotency schema verified.");
  } catch (err) {
    console.warn("Order idempotency schema info:", err.message);
  }
}

ensureOrderIdempotencySchema().catch(() => {});

async function ensureUserPasskeysSchema() {
  try {
    await db.query(`
      CREATE TABLE IF NOT EXISTS user_passkeys (
        id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        public_key TEXT NOT NULL,
        counter BIGINT NOT NULL DEFAULT 0,
        device_type VARCHAR(32) NOT NULL DEFAULT 'singleDevice',
        backed_up BOOLEAN NOT NULL DEFAULT FALSE,
        transports TEXT[] DEFAULT '{}',
        label VARCHAR(120) DEFAULT 'Device Passkey',
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        last_used_at TIMESTAMP WITH TIME ZONE
      );
      CREATE INDEX IF NOT EXISTS idx_user_passkeys_user_id ON user_passkeys (user_id);
    `);
    console.log("✅ User passkeys schema verified.");
  } catch (err) {
    console.warn("User passkeys schema info:", err.message);
  }
}

ensureUserPasskeysSchema().catch(() => {});

async function ensurePushSubscriptionsSchema() {
  try {
    await db.query(`
      CREATE TABLE IF NOT EXISTS push_subscriptions (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        endpoint TEXT NOT NULL UNIQUE,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        user_agent VARCHAR(255),
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        last_used_at TIMESTAMP WITH TIME ZONE
      );
      CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user_id ON push_subscriptions (user_id);
    `);
    console.log("✅ Push subscriptions schema verified.");
  } catch (err) {
    console.warn("Push subscriptions schema info:", err.message);
  }
}

ensurePushSubscriptionsSchema().catch(() => {});


