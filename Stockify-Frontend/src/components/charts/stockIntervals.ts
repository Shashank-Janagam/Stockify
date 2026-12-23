// Stock page timestamps already represent IST wall time in UTC fields.
const minute = 60000;
const day = 1440 * minute;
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
