// Indexed binary heap. Keep a handle on each order for O(log n) cancellation.
export class PriceHeap {
  rows = [];

  constructor(direction) {
    this.direction = direction;
  }

  before(a, b) {
    if (a.price !== b.price) return this.direction * (a.price - b.price) < 0;
    if (a.placed !== b.placed) return a.placed < b.placed;
    return a.sequence < b.sequence;
  }

  put(i, row) {
    this.rows[i] = row;
    row.index = i;
  }

  insert(row, i = this.rows.length) {
    while (i > 0) {
      const parent = Math.floor((i - 1) / 2);
      if (!this.before(row, this.rows[parent])) break;
      this.put(i, this.rows[parent]);
      i = parent;
    }
    this.put(i, row);
  }

  remove(row) {
    let i = row.index;
    if (i < 0) return;
    row.index = -1;
    const last = this.rows.pop();
    if (last === row) return;
    while (2 * i + 1 < this.rows.length) {
      let child = 2 * i + 1;
      const right = this.rows[child + 1];
      if (right && this.before(right, this.rows[child])) child++;
      if (!this.before(this.rows[child], last)) break;
      this.put(i, this.rows[child]);
      i = child;
    }
    this.insert(last, i);
  }

  take(price, time, matches) {
    // A delayed tick may predate a newer, more competitive order.
    const newer = [];
    while (this.rows.length) {
      const best = this.rows[0];
      if (this.direction * (best.price - price) > 0) break;
      this.remove(best);
      if (best.placed > time) newer.push(best);
      else matches.push(best);
    }
    for (const row of newer) this.insert(row);
  }
}
