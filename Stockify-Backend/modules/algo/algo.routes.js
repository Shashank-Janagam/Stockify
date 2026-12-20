import express from "express";
import fs from "fs";
import path from "path";

const router = express.Router();
import requireAuth from "../../Middleware/requireAuth.js";
import { db } from "../../db/sql.js";


// Path to streaming trader directory
const STREAMING_TRADER_DIR = path.resolve(process.cwd(), "../crewai/streamingtrader");
const ALT_STREAMING_TRADER_DIR = path.resolve(process.cwd(), "crewai/streamingtrader");

function getTraderFilePath(filename) {
  let primary = path.join(STREAMING_TRADER_DIR, filename);
  if (fs.existsSync(primary)) return primary;

  let secondary = path.join(ALT_STREAMING_TRADER_DIR, filename);
  if (fs.existsSync(secondary)) return secondary;

  let fallback = path.join(process.cwd(), "..", "Crewai", "streamingtrader", filename);
  if (fs.existsSync(fallback)) return fallback;

  return primary;
}

// GET /api/algo/status
router.get("/status", (req, res) => {
  try {
    const configPath = getTraderFilePath("config.json");
    const liveTxPath = getTraderFilePath("live_transactions.json");
    const simTxPath = getTraderFilePath("transactions.json");

    let config = {};
    if (fs.existsSync(configPath)) {
      try {
        config = JSON.parse(fs.readFileSync(configPath, "utf-8"));
      } catch (e) {}
    }

    let liveTx = [];
    if (fs.existsSync(liveTxPath)) {
      try {
        liveTx = JSON.parse(fs.readFileSync(liveTxPath, "utf-8"));
      } catch (e) {}
    }

    let simTx = [];
    if (fs.existsSync(simTxPath)) {
      try {
        simTx = JSON.parse(fs.readFileSync(simTxPath, "utf-8"));
      } catch (e) {}
    }

    const allTx = Array.isArray(liveTx) && liveTx.length > 0 ? liveTx : (Array.isArray(simTx) ? simTx : []);
    
    // Sort transactions reverse chronological
    const sortedTx = [...allTx].reverse();

    // Summary calculations
    let totalTrades = sortedTx.length;
    let buyCount = sortedTx.filter(t => t.action === "BUY").length;
    let sellCount = sortedTx.filter(t => t.action === "SELL").length;
    let totalVolume = sortedTx.reduce((acc, t) => acc + (t.total_value || 0), 0);

    res.json({
      success: true,
      config,
      summary: {
        totalTrades,
        buyCount,
        sellCount,
        totalVolume,
        lastActive: sortedTx[0]?.datetime_real || sortedTx[0]?.timestamp || null,
        mode: Array.isArray(liveTx) && liveTx.length > 0 ? "LIVE" : "SIMULATION"
      },
      transactions: sortedTx
    });
  } catch (err) {
    console.error("Algo status error:", err);
    res.status(500).json({ success: false, message: err.message });
  }
});

// POST /api/algo/config
router.post("/config", (req, res) => {
  try {
    const configPath = getTraderFilePath("config.json");
    let currentConfig = {};
    if (fs.existsSync(configPath)) {
      try {
        currentConfig = JSON.parse(fs.readFileSync(configPath, "utf-8"));
      } catch (e) {}
    }

    const updatedConfig = { ...currentConfig, ...req.body };
    fs.writeFileSync(configPath, JSON.stringify(updatedConfig, null, 4), "utf-8");

    res.json({ success: true, config: updatedConfig });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post("/session/start", requireAuth, async (req, res) => {
  const capital = Number(req.body.capital);
  if (!Number.isFinite(capital) || capital <= 0) return res.status(400).json({ error: "Invalid budget" });
  res.json({ success: true, capital, message: "Budget set. Wallet changes on fills only." });
});

router.post("/session/stop", requireAuth, (req, res) => res.json({ success: true }));

router.get("/session/order/:key", requireAuth, async (req, res) => {
  try {
    const { rows } = await db.query(
      "SELECT o.id, o.side, o.quantity, o.price, o.status, s.symbol FROM orders o JOIN users u ON u.id=o.user_id JOIN stocks s ON s.id=o.stock_id WHERE u.uid=$1 AND o.idempotency_key=$2",
      [req.user.uid, req.params.key]);
    res.status(rows.length ? 200 : 404).json(rows[0] || {});
  } catch { res.sendStatus(503); }
});

export default router;
