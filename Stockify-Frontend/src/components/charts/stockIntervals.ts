// Stock page timestamps already represent IST wall time in UTC fields.
const minute = 60000;
const day = 1440 * minute;
export const IST_OFFSET_MS = 5.5 * 3600 * 1000;
export const intervals = ["1m","2m","3m","5m","10m","15m","30m","1h","2h","4h","1d","1wk","1mo"] as const;
export type Interval = typeof intervals[number];

export function availableIntervals(range: string) {
  const first = ({ "1D":"1m", "1W":"1m", "1M":"2m", "3M":"1h", "6M":"1h", "1Y":"1h" } as Record<string,Interval>)[range] ?? "1d";
  const last = ({"1D":"4h","1W":"1d","1M":"1wk"} as Record<string,Interval>)[range] ?? "1mo";
  return intervals.slice(intervals.indexOf(first), intervals.indexOf(last)+1)
    .filter(i => range !== "1M" || i !== "3m");
}

export function sourceInterval(range:string, interval:Interval) {
  if (range === "1D") return "1m";
  if (["1d","1wk","1mo"].includes(interval)) return "1d";
  if (interval.endsWith("h")) return "1h";
  if (interval === "3m") return "1m";
  if (interval === "10m") return "5m";
  return interval;
}

type Bar = { x:number; o:number; h:number; l:number; c:number; volume?:number; v?:number };

function parseTickUtcMs(rawTimestamp?: string | number | Date | null, fallbackNow?: number): number {
  if (rawTimestamp == null) return fallbackNow ?? NaN;
  const ms = typeof rawTimestamp === "number" ? rawTimestamp : new Date(rawTimestamp).getTime();
  if (!Number.isFinite(ms) || ms <= 0) return NaN;
  return ms < 1e11 ? ms * 1000 : ms;
}

function isNseSession(shiftedMs: number): boolean {
  const d = new Date(shiftedMs);
  const dow = d.getUTCDay();
  const mins = d.getUTCHours() * 60 + d.getUTCMinutes();
  return dow !== 0 && dow !== 6 && mins >= 555 && mins <= 930;
}

export function isLiveSessionTimestamp(rawTimestamp?: string | number | Date | null, nowMs = Date.now()): boolean {
  const utcMs = parseTickUtcMs(rawTimestamp);
  if (!Number.isFinite(utcMs)) return false;
  const shiftedMs = utcMs + IST_OFFSET_MS;
  const todayIstDay = Math.floor((nowMs + IST_OFFSET_MS) / day);
  return Math.floor(shiftedMs / day) === todayIstDay && isNseSession(shiftedMs);
}

export function applyLiveTick(
  prev: Bar[],
  price: number,
  rawTimestamp?: string | number | Date | null,
  nowMs = Date.now()
): Bar[] {
  if (!Number.isFinite(price) || price <= 0) return prev;
  const utcMs = parseTickUtcMs(rawTimestamp, nowMs);
  if (!Number.isFinite(utcMs)) return prev;

  const shiftedMs = utcMs + IST_OFFSET_MS;
  const tickBucket = Math.floor(shiftedMs / minute) * minute;
  const tickDay = Math.floor(tickBucket / day);
  const inSession = isNseSession(tickBucket);

  if (!prev || prev.length === 0) {
    return [{ x: tickBucket, o: price, h: price, l: price, c: price }];
  }

  const lastIdx = prev.length - 1;
  const last = prev[lastIdx];
  const lastBucket = Math.floor(last.x / minute) * minute;
  const lastDay = Math.floor(lastBucket / day);

  if (tickDay > lastDay) {
    return inSession ? [{ x: tickBucket, o: price, h: price, l: price, c: price }] : prev;
  }
  if (tickDay < lastDay) return prev;

  if (tickBucket > lastBucket) {
    return inSession ? [...prev, { x: tickBucket, o: price, h: price, l: price, c: price }] : prev;
  }
  if (tickBucket < lastBucket) return prev;

  const nextH = Math.max(last.h, price);
  const nextL = Math.min(last.l, price);
  if (last.c === price && last.h === nextH && last.l === nextL) return prev;

  const updated = prev.slice();
  updated[lastIdx] = { ...last, c: price, h: nextH, l: nextL };
  return updated;
}

export function mergeLiveBars(prev: Bar[], incoming: Bar[]): Bar[] {
  const sortedIncoming = [...new Map(
    (incoming || []).map(bar => [Math.floor(bar.x / minute) * minute, bar])
  ).values()].sort((a, b) => a.x - b.x);
  if (!sortedIncoming.length) return prev;
  if (!prev || !prev.length) return sortedIncoming;

  const prevLast = prev[prev.length - 1];
  const incLast = sortedIncoming[sortedIncoming.length - 1];
  const prevLastBucket = Math.floor(prevLast.x / minute) * minute;
  const incLastBucket = Math.floor(incLast.x / minute) * minute;
  const prevDay = Math.floor(prevLastBucket / day);
  const incDay = Math.floor(incLastBucket / day);

  if (incDay > prevDay) return sortedIncoming;
  if (prevDay > incDay) return isNseSession(prevLastBucket) ? prev : sortedIncoming;

  const byMinute = new Map<number, Bar>();
  for (const bar of sortedIncoming) {
    byMinute.set(Math.floor(bar.x / minute) * minute, bar);
  }
  for (const bar of prev) {
    const key = Math.floor(bar.x / minute) * minute;
    const existing = byMinute.get(key);
    if (!existing) {
      if (isNseSession(key)) byMinute.set(key, bar);
    } else if (key === prevLastBucket && key === incLastBucket) {
      byMinute.set(key, {
        ...existing,
        c: bar.c,
        h: Math.max(existing.h, bar.h),
        l: Math.min(existing.l, bar.l),
      });
    }
  }
  return [...byMinute.values()].sort((a, b) => a.x - b.x);
}

function bucket(x:number, interval:Interval) {
  const midnight = Math.floor(x/day)*day;
  const date = new Date(x);
  if (interval === "1mo") return Date.UTC(date.getUTCFullYear(),date.getUTCMonth(),1);
  if (interval === "1wk") return midnight - ((date.getUTCDay()+6)%7)*day;
  if (interval === "1d") return midnight;
  const open = midnight + 555*minute;
  const width = parseInt(interval)*(interval.endsWith("h")?60:1)*minute;
  return open + Math.floor(Math.min(x-open,375*minute-1)/width)*width;
}

export function aggregateBars(data:Bar[], interval:Interval) {
  const bars:Bar[]=[];
  let previous:number|undefined;
  const sorted = [...new Map(data.map(bar=>[bar.x,bar])).values()].sort((a,b)=>a.x-b.x);
  for(const bar of sorted){
    const key=bucket(bar.x,interval);
    if(key!==previous){
      bars.push({...bar, x: interval.endsWith("m") || interval.endsWith("h") ? key : bar.x});
      previous=key;
      continue;
    }
    const current=bars[bars.length-1];
    current.c=bar.c;
    current.h=Math.max(current.h,bar.h);
    current.l=Math.min(current.l,bar.l);
    const a=current.volume??current.v, b=bar.volume??bar.v;
    current.volume=a!=null && b!=null ? a+b : undefined;
    delete current.v;
  }
  return bars;
}
