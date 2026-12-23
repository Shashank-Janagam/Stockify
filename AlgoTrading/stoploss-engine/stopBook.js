import { PriceHeap } from "../../OrderExecution/services/priceHeap.mjs";
import { advanceTrail } from "./trailing.js";

const normalize = symbol => symbol.toUpperCase().replace(/\.NS$/, "") + ".NS";

// Invert the trail formula at the next half-paisa rounding boundary. Bias
// slightly early for floating-point ties; advanceTrail checks the actual price.
function nextRaise(order) {
  const { unit, value } = order.trailing;
  const target = order.stopLoss + 0.005;
  const price = unit === "INR" ? target + value : target / (1 - value / 100);
  return price * (1 - 8 * Number.EPSILON);
}

function reprice(heap, entry, price) {
  heap.remove(entry);
  entry.price = price;
  heap.insert(entry);
}

export class StopBook {
  orders = new Map();
  symbols = new Map();
  trails = new Set();

  add(row) {
    const id = Number(row.orderId);
    const price = Number(row.stopLoss);
    if (!Number.isSafeInteger(id) || !row.symbol || !["SELL", "BUY"].includes(row.side)
        || !Number.isFinite(price) || price <= 0) return;
    const existing = this.orders.get(id);
    if (existing) {
      if (existing.order.trailing && row.trailing) {
        existing.order.quantity = Math.min(existing.order.quantity, row.quantity);
        if (price > existing.price) {
          existing.order.stopLoss = price;
          existing.order.saved = price;
          reprice(existing.stock.SELL, existing, price);
          reprice(existing.stock.raises, existing.raise, nextRaise(existing.order));
        }
      }
      return;
    }
    const symbol = normalize(row.symbol);
    if (!this.symbols.has(symbol)) {
      // A buy stop crosses upwards and a sell stop crosses downwards.
      this.symbols.set(symbol, { BUY: new PriceHeap(1), SELL: new PriceHeap(-1),
        raises: new PriceHeap(1), lastTick: 0 });
    }
    const stock = this.symbols.get(symbol);
    const order = { ...row, orderId: id, symbol, stopLoss: price, saved: row.saved ?? price };
    const entry = { order, stock, price, placed: 0, sequence: id, index: -1 };
    stock[row.side].insert(entry);
    this.orders.set(id, entry);
    if (row.trailing) {
      // Separate handles: trigger and raise priorities change independently.
      entry.raise = { entry, price: nextRaise(order), placed: 0, sequence: id, index: -1 };
      stock.raises.insert(entry.raise);
      this.trails.add(order);
    }
  }

  delete(id) {
    const entry = this.orders.get(Number(id));
    if (!entry) return;
    const { stock, order, raise } = entry;
    stock[order.side].remove(entry);
    if (raise) {
      stock.raises.remove(raise);
      this.trails.delete(order);
    }
    this.orders.delete(order.orderId);
    if (!stock.BUY.rows.length && !stock.SELL.rows.length) this.symbols.delete(order.symbol);
  }

  update(id, price, quantity) {
    const entry = this.orders.get(Number(id));
    if (!entry) return;
    if (quantity != null) {
      if (quantity === 0) return this.delete(id);
      if (Number.isSafeInteger(quantity) && quantity > 0) entry.order.quantity = quantity;
    }
    if (!entry.raise && Number.isFinite(price) && price > 0) {
      entry.order.stopLoss = price;
      reprice(entry.stock[entry.order.side], entry, price);
    }
  }

  take(symbol, price, quoteTime, onRaise) {
    const stock = this.symbols.get(normalize(symbol));
    if (!stock || !Number.isFinite(price) || price <= 0) return [];
    const stamp = Date.parse(quoteTime);
    if (!Number.isFinite(stamp) || stamp < stock.lastTick) return [];
    stock.lastTick = stamp;
    const matches = [];
    stock.BUY.take(price, stamp, matches);
    stock.SELL.take(price, stamp, matches);
    for (const { order } of matches) this.delete(order.orderId);

    // Drain before reinserting so a rounding tie cannot loop on the same tick.
    const candidates = [];
    stock.raises.take(price, stamp, candidates);
    for (const handle of candidates) {
      const entry = handle.entry;
      const changed = advanceTrail(entry.order, price, quoteTime) === "raise";
      if (changed) {
        reprice(stock.SELL, entry, entry.order.stopLoss);
        handle.price = nextRaise(entry.order);
      }
      stock.raises.insert(handle);
      if (changed) onRaise(entry.order);
    }
    return matches.map(entry => entry.order);
  }
}
