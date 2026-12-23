import {db as sql} from "../../db/sql.js";

// Mirrors the order route's pending BUY accounting. Reading never reserves funds.
export async function availableWallet(uid, client = sql) {
  const {rows} = await client.query(
    `SELECT COALESCE((
        SELECT available_balance FROM wallet_accounts
        WHERE user_id=u.id AND (account_type='LIVE' OR account_type IS NULL) LIMIT 1
      ),0) - COALESCE((
        SELECT SUM(quantity * COALESCE(price,0)) FROM orders
        WHERE user_id=u.id AND side='BUY' AND status='PENDING'
          AND (category IS NULL OR UPPER(category)!='STOPLOSS')
      ),0) AS available FROM users u WHERE uid=$1`, [uid]);
  const n = Number(rows[0]?.available ?? 0);
  if (!Number.isFinite(n)) throw Error("Wallet balance unavailable");
  return Math.max(0,n);
}

export function buyBudget(agent, wallet, price, held = 0) {
  const allocation = {conservative:.10,moderate:.18,aggressive:.25}[String(agent.riskTolerance).toLowerCase()] ?? .15;
  return Math.max(0,Math.min(wallet,Number(agent.cashBalance ?? agent.virtualCapital),
    Number(agent.virtualCapital)*allocation,Number(agent.virtualCapital)*.35-held*price));
}
