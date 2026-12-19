import express from "express";
import requireAuth from "../../Middleware/requireAuth.js";
import { db } from "../../db/sql.js";

const router = express.Router();

/**
 * DEBUG ENDPOINT - Check wallet_transactions and trades data
 */
router.get("/debug", requireAuth, async (req, res) => {
  try {
    const { uid } = req.user;

    // Get user ID
    const userRes = await db.query(`SELECT id FROM users WHERE uid=$1`, [uid]);
    if (userRes.rows.length === 0) return res.json({ error: "User not found" });
    const userId = userRes.rows[0].id;

    // Get all wallet transactions for this user
    const wtRes = await db.query(
      `SELECT id, transaction_type, reference_type, reference_id, amount, created_at 
       FROM wallet_transactions 
       WHERE user_id = $1 
       ORDER BY created_at DESC`,
      [userId]
    );

    // Get all trades for this user
    const tradesRes = await db.query(
      `SELECT t.id, t.order_id, t.side, t.quantity, t.price, s.symbol, s.stock_name
       FROM trades t
       LEFT JOIN stocks s ON t.stock_id = s.id
       WHERE t.user_id = $1
       ORDER BY t.created_at DESC`,
      [userId]
    );

    // Try the JOIN query
    const joinRes = await db.query(
      `SELECT
        wt.id as wt_id,
        wt.transaction_type,
        wt.reference_type,
        wt.reference_id,
        t.id as trade_id,
        t.side,
        t.quantity,
        t.price,
        s.symbol,
        s.stock_name
      FROM wallet_transactions wt
      LEFT JOIN trades t ON (wt.reference_type = 'TRADE' AND wt.reference_id = t.id)
      LEFT JOIN stocks s ON t.stock_id = s.id
      WHERE wt.user_id = $1 AND wt.reference_type = 'TRADE'
      ORDER BY wt.created_at DESC`,
      [userId]
    );

    res.json({
      userId,
      walletTransactions: wtRes.rows,
      trades: tradesRes.rows,
      joinResult: joinRes.rows,
      summary: {
        totalWalletTransactions: wtRes.rows.length,
        totalTrades: tradesRes.rows.length,
        joinedRows: joinRes.rows.length
      }
    });

  } catch (err) {
    console.error("Debug endpoint error:", err);
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/transactions
 * Returns latest 50 wallet transactions for logged-in user
 */
router.get("/", requireAuth, async (req, res) => {
  try {
    const { uid } = req.user;

    // 1️⃣ Resolve User ID
    const userRes = await db.query(`SELECT id FROM users WHERE uid=$1`, [uid]);
    if (userRes.rows.length === 0) return res.json([]);
    const userId = userRes.rows[0].id;

    // 2️⃣ Query Transactions with JOINS & fallback for executed trades
    console.log('🔍 Fetching transactions for userId:', userId);
    const result = await db.query(
      `
      WITH user_trades AS (
        SELECT
          t.id AS trade_id,
          t.order_id,
          t.user_id,
          t.side,
          t.quantity,
          t.price,
          (t.quantity * t.price) AS trade_amount,
          t.realized_pnl,
          t.created_at AS trade_created_at,
          s.symbol,
          s.stock_name
        FROM trades t
        LEFT JOIN stocks s ON t.stock_id = s.id
        WHERE t.user_id = $1
      ),
      user_wt AS (
        SELECT
          wt.id,
          wt.user_id,
          wt.transaction_type,
          wt.reference_type,
          wt.reference_id,
          wt.amount,
          wt.balance_after,
          wt.created_at
        FROM wallet_transactions wt
        WHERE wt.user_id = $1
      )
      -- 1. All wallet transactions joined with trade info
      SELECT
        wt.id::text AS id,
        wt.transaction_type,
        wt.reference_type,
        wt.reference_id,
        wt.amount,
        wt.balance_after,
        wt.created_at,
        ut.trade_id,
        ut.side,
        ut.quantity,
        ut.price,
        ut.realized_pnl,
        ut.symbol,
        ut.stock_name
      FROM user_wt wt
      LEFT JOIN user_trades ut ON (
        wt.reference_type = 'TRADE' AND (
          wt.reference_id = ut.trade_id::text OR 
          wt.reference_id = ut.order_id::text
        )
      )

      UNION ALL

      -- 2. Any executed trades that do not have a wallet_transaction entry
      SELECT
        ('trade_' || ut.trade_id) AS id,
        (CASE WHEN ut.side = 'BUY' THEN 'DEBIT' ELSE 'CREDIT' END) AS transaction_type,
        'TRADE' AS reference_type,
        ut.trade_id::text AS reference_id,
        ut.trade_amount AS amount,
        NULL AS balance_after,
        ut.trade_created_at AS created_at,
        ut.trade_id,
        ut.side,
        ut.quantity,
        ut.price,
        ut.realized_pnl,
        ut.symbol,
        ut.stock_name
      FROM user_trades ut
      WHERE NOT EXISTS (
        SELECT 1 FROM user_wt wt
        WHERE wt.reference_type = 'TRADE'
          AND (wt.reference_id = ut.trade_id::text OR wt.reference_id = ut.order_id::text)
      )

      ORDER BY created_at DESC
      LIMIT 100
      `,
      [userId]
    );
   

    // 3️⃣ Map to Frontend Format
    const mappedData = result.rows.map(txn => {
        let frontendType = 'DEBIT';
        const tType = txn.transaction_type;
        
        if (tType === 'DEPOSIT' || tType === 'SELL' || tType === 'REFUND' || tType === 'CREDIT') {
            frontendType = 'CREDIT';
        }

        let title = `${tType} - ${txn.reference_type || ''}`;
        
        // Detailed Description for Trades
        if (txn.symbol && txn.side) {
            const action = txn.side === 'BUY' ? 'Bought' : 'Sold';
            title = `${action} ${txn.stock_name || txn.symbol}`;
        } else if (tType === 'DEPOSIT' && (!txn.reference_type || !txn.reference_type.toLowerCase().includes('algo'))) {
             title = 'Wallet Deposit';
        }

        return {
            id: txn.id,
            type: frontendType, 
            title: title,
            amount: Number(txn.amount),
            balance_after: Number(txn.balance_after),
            created_at: txn.created_at, // Send IST timestamp as-is
            
            // Extra info for frontend
            symbol: txn.symbol,
            details: txn.symbol ? `${txn.quantity} @ ${txn.price}` : null,
            pnl: txn.realized_pnl ? Number(txn.realized_pnl) : null
        };
      });
    
    res.json(mappedData);

  } catch (err) {
    console.error("Fetch transactions error:", err);
    res.status(500).json({ error: "Failed to fetch transactions" });
  }
});

export default router;
