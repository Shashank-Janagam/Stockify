import {useEffect, useRef, useState} from "react";
import {useWebSocket} from "../../context/WebSocketContext";
import "./marketDepth.css";

type Level = {price:number; quantity:number};
type Depth = {
  bids:Level[]; asks:Level[];
  totalBuyQuantity:number|null; totalSellQuantity:number|null;
  source:"upstox"|"simulated"; timestamp:string;
};
const money = new Intl.NumberFormat("en-IN",{minimumFractionDigits:2,maximumFractionDigits:2});
const qty = (n?:number|null) => n?.toLocaleString("en-IN") ?? "—";

function Size({value,max}:{value?:number; max:number}) {
  const ref = useRef<HTMLSpanElement>(null);
  const prev = useRef(value);
  useEffect(() => {
    const old = prev.current;
    prev.current = value;
    if (old == null || value == null || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const flash = ref.current?.animate?.([{backgroundColor:"color-mix(in srgb,currentColor 24%,transparent)"},{backgroundColor:"transparent"}],200);
    return () => flash?.cancel();
  },[value]);
  return <span className="md-size">
    <i style={{width:100*(value ?? 0)/max+"%"}}/><span ref={ref}>{qty(value)}</span>
  </span>;
}

export default function MarketDepth({symbol,hidden,closed,busy,onPick}:{
  symbol:string; hidden:boolean; closed:boolean; busy:boolean;
  onPick:(side:"BUY"|"SELL",price:number)=>void;
}) {
  const {subscribe,unsubscribe,listen,isConnected} = useWebSocket();
  const [open,setOpen] = useState(true);
  const [book,setBook] = useState<{symbol:string; depth:Depth|null}|null>(null);
  const [now,setNow] = useState(Date.now);
  const clean = symbol.toUpperCase().replace(/\.NS$/,"");
  const depth = book?.symbol === clean ? book.depth : null;
  useEffect(() => {
    if (hidden || !open) return;
    setBook(null);
    setNow(Date.now());
    const release = listen(message => {
      if (message.type !== "MARKET_DEPTH" || message.symbol !== clean) return;
      const incoming = message.data as Depth|null;
      setNow(Date.now());
      setBook(prev => prev?.symbol === clean && incoming && prev.depth &&
        Date.parse(incoming.timestamp) < Date.parse(prev.depth.timestamp)
        ? prev : {symbol:clean,depth:incoming});
    });
    subscribe("MARKET_DEPTH",{symbol});
    const timer = setInterval(()=>setNow(Date.now()),5000);
    return () => { clearInterval(timer); release(); unsubscribe("MARKET_DEPTH",{symbol}); };
  },[symbol,open,hidden,listen]);
  if (hidden) return null;
  const simulated = depth?.source === "simulated";
  const time = Date.parse(depth?.timestamp ?? "");
  const stale = !Number.isFinite(time) || now-time > 30000;
  const status = closed && !simulated ? "Market closed" : !isConnected ? "Reconnecting" :
    !depth ? "Waiting" : stale ? "Last available" : simulated ? "Simulated" : "Live";
  const buy = depth?.totalBuyQuantity;
  const sell = depth?.totalSellQuantity;
  const ratio = buy != null && sell != null && buy+sell > 0 ? 100*buy/(buy+sell) : null;
  const max = Math.max(1,...[...(depth?.bids ?? []),...(depth?.asks ?? [])].map(l=>l.quantity));
  const bid = depth?.bids[0]?.price;
  const ask = depth?.asks[0]?.price;
  const spread = bid && ask && ask >= bid ? "₹"+money.format(ask-bid)+" · "+((ask-bid)*100/bid).toFixed(2)+"%" : "—";
  function pick(level:Level|undefined,side:"BUY"|"SELL") {
    if (!level) return <span>—</span>;
    const label = side+" limit at ₹"+money.format(level.price);
    return <button type="button" disabled={busy || !isConnected || stale || (closed && !simulated)}
      title={label} aria-label={label} onClick={()=>onPick(side,level.price)}>{money.format(level.price)}</button>;
  }
  return <section className="market-depth" aria-label="Market depth" data-status={status}>
    <button type="button" className="market-depth-toggle" aria-expanded={open} onClick={()=>setOpen(!open)}>
      <strong>Market depth</strong>
      <span>{open ? (simulated && status !== "Simulated" ? "Simulated · " : "")+status+" ⌃" : "Show ⌄"}</span>
    </button>
    {open && (depth ? <>
      <div className="market-depth-balance">
        <span>Buy <strong>{ratio == null ? "—" : ratio.toFixed(2)+"%"}</strong></span>
        <span>Sell <strong>{ratio == null ? "—" : (100-ratio).toFixed(2)+"%"}</strong></span>
      </div>
      <div className="market-depth-ratio" data-available={ratio != null}>
        {ratio != null && <span style={{width:ratio+"%"}}/>}
      </div>
      <div className="md-grid md-head"><span>Bid price</span><span>Qty</span><span>Qty</span><span>Ask price</span></div>
      {Array.from({length:5},(_,i)=><div key={i} className="md-grid md-row">
        {pick(depth.bids[i],"BUY")}
        <Size value={depth.bids[i]?.quantity} max={max}/>
        <Size value={depth.asks[i]?.quantity} max={max}/>
        {pick(depth.asks[i],"SELL")}
      </div>)}
      <div className="md-total"><strong>{qty(buy)}</strong><span>Total quantity</span><strong>{qty(sell)}</strong></div>
      <div className="md-footer"><span>Spread <b>{spread}</b></span>
        <span>{Number.isFinite(time) && new Date(time).toLocaleTimeString("en-IN",{timeZone:"Asia/Kolkata"})+" IST"}
          {simulated && " · Generated for testing"}</span>
      </div>
    </> : <p className="market-depth-empty">{isConnected ? "Waiting for bid and ask data" : "Reconnecting to market data"}</p>)}
  </section>;
}
