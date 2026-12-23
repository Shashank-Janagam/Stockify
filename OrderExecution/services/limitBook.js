import { PriceHeap } from "./priceHeap.mjs";

export class LimitBook {
  orders = new Map();
  symbols = new Map();

  add(row) {
    const id = String(row.id);
    if (this.orders.has(id)) return;
    const symbol = row.symbol.toUpperCase().replace(/\.NS$/, "");
    const price = Number(row.price);
    const placed = Number(row.placed_ms);
    if (!["BUY", "SELL"].includes(row.side) || !Number.isFinite(price) || price <= 0 ||
        !Number.isFinite(placed) || placed <= 0) return;
    if (!this.symbols.has(symbol)) {
      this.symbols.set(symbol, { BUY: new PriceHeap(-1), SELL: new PriceHeap(1), count: 0 });
    }
    const stock = this.symbols.get(symbol);
    const entry = { id, symbol, price, placed, sequence: BigInt(id), row, index: -1 };
    stock.count++;
    stock[row.side].insert(entry);
    this.orders.set(id, entry);
  }

  delete(id) {
    const entry = this.orders.get(String(id));
    if (!entry) return;
    const stock = this.symbols.get(entry.symbol);
    stock[entry.row.side].remove(entry);
    this.orders.delete(entry.id);
    if (--stock.count === 0) this.symbols.delete(entry.symbol);
  }

  // Matched entries stay out of the heaps until the database confirms a retry.
  rearm(id) {
    const entry = this.orders.get(String(id));
    if (entry?.index === -1) this.symbols.get(entry.symbol)[entry.row.side].insert(entry);
  }

  take(symbol, price, time) {
    const stock = this.symbols.get(symbol);
    const matches = [];
    if (stock) {
      stock.BUY.take(price, time, matches);
      stock.SELL.take(price, time, matches);
    }
    return matches;
  }
}
