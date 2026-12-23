import { useId, useLayoutEffect, useRef, useState } from "react";
import { CalendarDays, Check, ChevronDown, Clock3 } from "lucide-react";

const units: Record<string, string> = {
  m: "minute",
  h: "hour",
  d: "day",
  wk: "week",
  mo: "month",
  D: "day",
  W: "week",
  M: "month",
  Y: "year",
};
function describe(value: string) {
  const match = value.match(/^(\d+)([a-zA-Z]+)$/);
  return match
    ? match[1] + " " + units[match[2]] + (match[1] === "1" ? "" : "s")
    : "All history";
}

export default function ChartDropdown({
  range = false,
  value,
  options,
  onChange,
}: {
  range?: boolean;
  value: string;
  options: string[];
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  const label = range ? "Chart range" : "Chart interval";
  const Icon = range ? CalendarDays : Clock3;
  function dismiss() {
    setOpen(false);
    button.current?.focus({ preventScroll: true });
  }
  useLayoutEffect(() => {
    if (!open) return;
    const list = menu.current!,
      trigger = button.current!;
    const place = () => {
      const r = trigger.getBoundingClientRect();
      const below = innerHeight - r.bottom - 14;
      const above = r.top - 14;
      const up = below < 260 && above > below;
      list.style.maxHeight = Math.min(380, up ? above : below) + "px";
      list.style.left =
        Math.max(8, Math.min(r.left, innerWidth - list.offsetWidth - 8)) + "px";
      list.style.top =
        (up ? r.top - 6 - list.offsetHeight : r.bottom + 6) + "px";
    };
    function outside(e: Event) {
      if (
        !trigger.contains(e.target as Node) &&
        !list.contains(e.target as Node)
      )
        setOpen(false);
    }
    place();
    const selected = list.querySelector<HTMLButtonElement>(
      '[aria-selected="true"]',
    );
    selected?.focus({ preventScroll: true });
    if (selected) list.scrollTop = selected.offsetTop - list.clientHeight / 2;
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);
  return (
    <div className="chart-picker">
      <button
        ref={button}
        type="button"
        className="picker-trigger"
        aria-label={label + ", " + describe(value)}
        title={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => {
          if (["ArrowUp", "ArrowDown"].includes(e.key)) {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        <Icon size={15} />
        {value}
        <ChevronDown size={14} />
      </button>
      {open && (
        <div
          className="picker-menu"
          role="listbox"
          ref={menu}
          id={id}
          aria-label={label}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              dismiss();
              return;
            }
            const items = Array.from(
              e.currentTarget.querySelectorAll<HTMLButtonElement>("button"),
            );
            const index = items.indexOf(
              document.activeElement as HTMLButtonElement,
            );
            const next: Record<string, number> = {
              Home: 0,
              End: items.length - 1,
              ArrowDown: (index + 1) % items.length,
              ArrowUp: (index + items.length - 1) % items.length,
            };
            if (e.key in next) {
              e.preventDefault();
              items[next[e.key]].focus();
            }
          }}
        >
          <div className="picker-label">{label}</div>
          {options.map((option) => (
            <button
              key={option}
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={value === option}
              onClick={() => {
                onChange(option);
                dismiss();
              }}
            >
              <span>{describe(option)}</span>
              {value === option ? <Check size={16} /> : <small>{option}</small>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
