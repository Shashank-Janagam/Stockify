import ChartDropdown from "./ChartDropdown";
const frames = ["1D", "1W", "1M", "3M", "6M", "1Y","3Y","5Y", "All"];

export default function TimeframeBar({
  compact,
  active,
  onChange
}: {
  compact?: boolean;
  active: string;
  onChange: (f: string) => void;
}) {
  if (compact) return (
    <ChartDropdown range value={active} options={frames} onChange={onChange} />
  );
  return (
    <div className="timeframe-bar">
      {frames.map(f => (
        <button
          key={f}
          className={active === f ? "active" : ""}  
          onClick={() => onChange(f)}
        >
          {f}
        </button>
      ))}
    </div>
  );
}
