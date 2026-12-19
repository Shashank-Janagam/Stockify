import express from "express";
import { db } from "../../db/sql.js";
import requireAuth from "../../Middleware/requireAuth.js";

const router = express.Router();

let tablesInitialized = false;

// Auto-create replay tables if they do not exist
export async function initReplayTables() {
  if (tablesInitialized) return;
  try {
    await db.query(`
      CREATE TABLE IF NOT EXISTS replay_sessions (
        id SERIAL PRIMARY KEY,
        user_id INT NOT NULL,
        symbol VARCHAR(50) NOT NULL,
        replay_date VARCHAR(20) NOT NULL,
        interval_used VARCHAR(10) DEFAULT '1m',
        initial_capital NUMERIC(15, 2) DEFAULT 100000,
        current_cash NUMERIC(15, 2) DEFAULT 100000,
        status VARCHAR(20) DEFAULT 'RUNNING',
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        completed_at TIMESTAMP WITH TIME ZONE
      );

      CREATE TABLE IF NOT EXISTS sim_orders (
        id SERIAL PRIMARY KEY,
        user_id INT NOT NULL,
        stock_id INT NOT NULL,
        side VARCHAR(10) NOT NULL,
        order_type VARCHAR(20) DEFAULT 'MARKET',
        quantity NUMERIC(15, 2) NOT NULL,
        price NUMERIC(15, 2),
        status VARCHAR(20) DEFAULT 'EXECUTED',
        executed_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        sell_type VARCHAR(20) DEFAULT 'Delivery',
        category VARCHAR(50) DEFAULT 'REGULAR',
        replay_session_id INT REFERENCES replay_sessions(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS sim_trades (
        id SERIAL PRIMARY KEY,
        order_id INT,
        user_id INT NOT NULL,
        stock_id INT NOT NULL,
        side VARCHAR(10) NOT NULL,
        quantity NUMERIC(15, 2) NOT NULL,
        price NUMERIC(15, 2) NOT NULL,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        replay_session_id INT REFERENCES replay_sessions(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS sim_positions (
        id SERIAL PRIMARY KEY,
        user_id INT NOT NULL,
        stock_id INT NOT NULL,
        quantity NUMERIC(15, 2) NOT NULL DEFAULT 0,
        average_price NUMERIC(15, 2) NOT NULL DEFAULT 0,
        product_type VARCHAR(20) DEFAULT 'Delivery',
        replay_session_id INT REFERENCES replay_sessions(id) ON DELETE CASCADE,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      );

      -- Ensure columns exist in case tables existed prior with different column names
      ALTER TABLE sim_positions ADD COLUMN IF NOT EXISTS quantity NUMERIC(15, 2) DEFAULT 0;
      ALTER TABLE sim_positions ADD COLUMN IF NOT EXISTS average_price NUMERIC(15, 2) DEFAULT 0;
      ALTER TABLE sim_positions ADD COLUMN IF NOT EXISTS product_type VARCHAR(20) DEFAULT 'Delivery';
      ALTER TABLE sim_positions ADD COLUMN IF NOT EXISTS replay_session_id INT;
      ALTER TABLE sim_positions ADD COLUMN IF NOT EXISTS created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW();
      ALTER TABLE sim_positions ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW();

      ALTER TABLE sim_orders ADD COLUMN IF NOT EXISTS user_id INT;
      ALTER TABLE sim_orders ADD COLUMN IF NOT EXISTS stock_id INT;
      ALTER TABLE sim_orders ADD COLUMN IF NOT EXISTS side VARCHAR(10);
      ALTER TABLE sim_orders ADD COLUMN IF NOT EXISTS order_type VARCHAR(20) DEFAULT 'MARKET';
      ALTER TABLE sim_orders ADD COLUMN IF NOT EXISTS quantity NUMERIC(15, 2);
      ALTER TABLE sim_orders ADD COLUMN IF NOT EXISTS price NUMERIC(15, 2);
      ALTER TABLE sim_orders ADD COLUMN IF NOT EXISTS status VARCHAR(20) DEFAULT 'EXECUTED';
      ALTER TABLE sim_orders ADD COLUMN IF NOT EXISTS executed_at TIMESTAMP WITH TIME ZONE DEFAULT NOW();
      ALTER TABLE sim_orders ADD COLUMN IF NOT EXISTS created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW();
      ALTER TABLE sim_orders ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW();
      ALTER TABLE sim_orders ADD COLUMN IF NOT EXISTS sell_type VARCHAR(20) DEFAULT 'Delivery';
      ALTER TABLE sim_orders ADD COLUMN IF NOT EXISTS category VARCHAR(50) DEFAULT 'REGULAR';
      ALTER TABLE sim_orders ADD COLUMN IF NOT EXISTS replay_session_id INT;

      ALTER TABLE sim_trades ADD COLUMN IF NOT EXISTS order_id INT;
      ALTER TABLE sim_trades ADD COLUMN IF NOT EXISTS user_id INT;
      ALTER TABLE sim_trades ADD COLUMN IF NOT EXISTS stock_id INT;
      ALTER TABLE sim_trades ADD COLUMN IF NOT EXISTS side VARCHAR(10);
      ALTER TABLE sim_trades ADD COLUMN IF NOT EXISTS quantity NUMERIC(15, 2);
      ALTER TABLE sim_trades ADD COLUMN IF NOT EXISTS price NUMERIC(15, 2);
      ALTER TABLE sim_trades ADD COLUMN IF NOT EXISTS created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW();
      ALTER TABLE sim_trades ADD COLUMN IF NOT EXISTS replay_session_id INT;

      ALTER TABLE replay_sessions ADD COLUMN IF NOT EXISTS user_id INT;
      ALTER TABLE replay_sessions ADD COLUMN IF NOT EXISTS symbol VARCHAR(50);
      ALTER TABLE replay_sessions ADD COLUMN IF NOT EXISTS replay_date VARCHAR(20);
      ALTER TABLE replay_sessions ADD COLUMN IF NOT EXISTS interval_used VARCHAR(10) DEFAULT '1m';
      ALTER TABLE replay_sessions ADD COLUMN IF NOT EXISTS initial_capital NUMERIC(15, 2) DEFAULT 100000;
      ALTER TABLE replay_sessions ADD COLUMN IF NOT EXISTS current_cash NUMERIC(15, 2) DEFAULT 100000;
      ALTER TABLE replay_sessions ADD COLUMN IF NOT EXISTS status VARCHAR(20) DEFAULT 'RUNNING';
      ALTER TABLE replay_sessions ADD COLUMN IF NOT EXISTS created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW();
      ALTER TABLE replay_sessions ADD COLUMN IF NOT EXISTS completed_at TIMESTAMP WITH TIME ZONE;
    `);

    // Ensure unique constraint exists for ON CONFLICT in simBuyStock
    try {
      await db.query(`
        ALTER TABLE sim_positions 
        ADD CONSTRAINT uq_sim_positions UNIQUE (user_id, stock_id, product_type, replay_session_id)
      `);
    } catch (_) {
      // Constraint already exists, ignore
    }

    tablesInitialized = true;
    console.log("✅ Replay simulation tables and schema columns initialized successfully.");
  } catch (err) {
    console.error("⚠️ Failed to initialize replay tables:", err.message);
  }
}

// Initialize tables immediately
initReplayTables().catch(() => {});

// ─────────────────────────────────────────────────────────────
// POST /api/replay/sessions
// Create a brand-new replay session with its own isolated wallet.
// ─────────────────────────────────────────────────────────────
router.post("/sessions", requireAuth, async (req, res) => {
  try {
    await initReplayTables();
    const { uid } = req.user;
    const { symbol, replay_date, interval_used = "1m", initial_capital = 100000 } = req.body;

    if (!symbol || !replay_date) {
      return res.status(400).json({ error: "symbol and replay_date are required" });
    }

    const userRes = await db.query(`SELECT id FROM users WHERE uid = $1`, [uid]);
    if (userRes.rows.length === 0) return res.status(404).json({ error: "User not found" });
    const userId = userRes.rows[0].id;

    // Always create a NEW session — never reuse an existing one.
    const sessionRes = await db.query(
      `INSERT INTO replay_sessions
         (user_id, symbol, replay_date, interval_used, initial_capital, current_cash, status)
       VALUES ($1, $2, $3, $4, $5, $5, 'RUNNING')
       RETURNING id, initial_capital, current_cash, created_at`,
      [userId, symbol.replace(".NS", ""), replay_date, interval_used, Number(initial_capital)]
    );

    const session = sessionRes.rows[0];
    res.json({
      sessionId: session.id,
      initialCapital: Number(session.initial_capital),
      currentCash: Number(session.current_cash),
      createdAt: session.created_at,
    });
  } catch (err) {
    console.error("create session error:", err);
    res.status(500).json({ error: "Failed to create replay session" });
  }
});

// ─────────────────────────────────────────────────────────────
// GET /api/replay/sessions
// List all past sessions for the user (optionally filtered by symbol).
// ─────────────────────────────────────────────────────────────
router.get("/sessions", requireAuth, async (req, res) => {
  try {
    const { uid } = req.user;
    const { symbol } = req.query;

    const userRes = await db.query(`SELECT id FROM users WHERE uid = $1`, [uid]);
    if (userRes.rows.length === 0) return res.json([]);
    const userId = userRes.rows[0].id;

    let query = `
      SELECT
        rs.id,
        rs.symbol,
        rs.replay_date,
        rs.interval_used,
        rs.initial_capital,
        rs.current_cash,
        rs.status,
        rs.created_at,
        rs.completed_at,
        (rs.current_cash - rs.initial_capital) AS pnl,
        ROUND(((rs.current_cash - rs.initial_capital) / rs.initial_capital) * 100, 2) AS return_pct,
        (SELECT COUNT(*) FROM sim_trades WHERE replay_session_id = rs.id) AS trade_count
      FROM replay_sessions rs
      WHERE rs.user_id = $1
    `;
    const params = [userId];

    if (symbol) {
      query += ` AND rs.symbol = $2`;
      params.push(symbol.replace(".NS", ""));
    }

    query += ` ORDER BY rs.created_at DESC LIMIT 50`;

    const result = await db.query(query, params);
    res.json(result.rows.map(r => ({
      id: r.id,
      symbol: r.symbol,
      replayDate: r.replay_date,
      intervalUsed: r.interval_used,
      initialCapital: Number(r.initial_capital),
      currentCash: Number(r.current_cash),
      pnl: Number(r.pnl),
      returnPct: Number(r.return_pct),
      status: r.status,
      tradeCount: Number(r.trade_count),
      createdAt: r.created_at,
      completedAt: r.completed_at,
    })));
  } catch (err) {
    console.error("list sessions error:", err);
    res.status(500).json({ error: "Failed to list replay sessions" });
  }
});

// ─────────────────────────────────────────────────────────────
// GET /api/replay/sessions/:id
// Get full detail of a single session.
// ─────────────────────────────────────────────────────────────
router.get("/sessions/:id", requireAuth, async (req, res) => {
  try {
    const { uid } = req.user;
    const sessionId = Number(req.params.id);

    const userRes = await db.query(`SELECT id FROM users WHERE uid = $1`, [uid]);
    if (userRes.rows.length === 0) return res.status(404).json({ error: "User not found" });
    const userId = userRes.rows[0].id;

    const sessionRes = await db.query(
      `SELECT rs.*,
              (rs.current_cash - rs.initial_capital) AS pnl,
              ROUND(((rs.current_cash - rs.initial_capital) / rs.initial_capital) * 100, 2) AS return_pct,
              (SELECT COUNT(*) FROM sim_trades WHERE replay_session_id = rs.id) AS trade_count
       FROM replay_sessions rs
       WHERE rs.id = $1 AND rs.user_id = $2`,
      [sessionId, userId]
    );

    if (sessionRes.rows.length === 0) {
      return res.status(404).json({ error: "Session not found" });
    }

    const r = sessionRes.rows[0];
    res.json({
      id: r.id,
      symbol: r.symbol,
      replayDate: r.replay_date,
      intervalUsed: r.interval_used,
      initialCapital: Number(r.initial_capital),
      currentCash: Number(r.current_cash),
      pnl: Number(r.pnl),
      returnPct: Number(r.return_pct),
      status: r.status,
      tradeCount: Number(r.trade_count),
      createdAt: r.created_at,
      completedAt: r.completed_at,
    });
  } catch (err) {
    console.error("get session error:", err);
    res.status(500).json({ error: "Failed to get session" });
  }
});

// ─────────────────────────────────────────────────────────────
// GET /api/replay/sessions/:id/trades
// Get all trades for a specific session (never leaks between sessions).
// ─────────────────────────────────────────────────────────────
router.get("/sessions/:id/trades", requireAuth, async (req, res) => {
  try {
    const { uid } = req.user;
    const sessionId = Number(req.params.id);

    const userRes = await db.query(`SELECT id FROM users WHERE uid = $1`, [uid]);
    if (userRes.rows.length === 0) return res.json([]);
    const userId = userRes.rows[0].id;

    // Verify session belongs to user
    const sessionCheck = await db.query(
      `SELECT id FROM replay_sessions WHERE id = $1 AND user_id = $2`,
      [sessionId, userId]
    );
    if (sessionCheck.rows.length === 0) return res.status(404).json({ error: "Session not found" });

    const tradesRes = await db.query(
      `SELECT st.side, st.quantity, st.price, st.created_at, s.symbol
       FROM sim_trades st
       JOIN stocks s ON s.id = st.stock_id
       WHERE st.replay_session_id = $1 AND st.user_id = $2
       ORDER BY st.created_at ASC`,
      [sessionId, userId]
    );

    res.json(tradesRes.rows.map(r => ({
      side: r.side,
      quantity: Number(r.quantity),
      pricePerShare: Number(r.price),
      symbol: r.symbol,
      createdAtIST: r.created_at,
    })));
  } catch (err) {
    console.error("get session trades error:", err);
    res.status(500).json({ error: "Failed to get session trades" });
  }
});

// ─────────────────────────────────────────────────────────────
// POST /api/replay/sessions/:id/complete
// Mark session as COMPLETED.
// ─────────────────────────────────────────────────────────────
router.post("/sessions/:id/complete", requireAuth, async (req, res) => {
  try {
    const { uid } = req.user;
    const sessionId = Number(req.params.id);

    const userRes = await db.query(`SELECT id FROM users WHERE uid = $1`, [uid]);
    if (userRes.rows.length === 0) return res.status(404).json({ error: "User not found" });
    const userId = userRes.rows[0].id;

    await db.query(
      `UPDATE replay_sessions
       SET status = 'COMPLETED', completed_at = NOW()
       WHERE id = $1 AND user_id = $2`,
      [sessionId, userId]
    );

    res.json({ success: true });
  } catch (err) {
    console.error("complete session error:", err);
    res.status(500).json({ error: "Failed to complete session" });
  }
});

export default router;
