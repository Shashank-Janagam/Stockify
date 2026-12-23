import { useRef, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Eye,
  EyeOff,
  SlidersHorizontal,
  X,
  Plus,
  Search,
  Star,
} from "lucide-react";
import {
  LineChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  ReferenceLine,
} from "recharts";
import {
  catalog,
  computeStudies,
  group,
  title,
  validParams,
  type Plot,
  type Study,
} from "./stockStudies";
import "./stockIndicators.css";

const storage = "paperbull.stock.indicators.v2";
const colors = ["#398acf", "#dc9140", "#27ac84", "#9674dd", "#dc6389"];
const keys = Object.keys(catalog);
function create(key: string, index: number): Study {
  return {
    id: crypto.randomUUID?.() ?? Math.random().toString(36).slice(2),
    key,
    params: { ...catalog[key][1] },
    color: colors[index % colors.length],
    width: 2,
    hidden: false,
  };
}
function read() {
  try {
    const saved = JSON.parse(localStorage.getItem(storage) || "null");
    if (Array.isArray(saved?.studies) && Array.isArray(saved.favorites)) {
      const studies: Study[] = saved.studies.filter(
        (s: Study) =>
          s &&
          keys.includes(s.key) &&
          typeof s.id === "string" &&
          validParams(s.key, s.params) &&
          /^#[0-9a-f]{6}$/i.test(s.color) &&
          [1, 2, 3, 4].includes(s.width),
      );
      const favorites: string[] = saved.favorites.filter((k: string) =>
        keys.includes(k),
      );
      return { studies, favorites, combined: saved.combined === true };
    }
  } catch {
    /* Storage can be disabled. */
  }
  return {
    studies: [create("rsi", 0)],
    favorites: [] as string[],
    combined: false,
  };
}

function Pane({
  plots,
  daily,
  timeline,
  fit,
  rsi,
}: {
  plots: (Plot & { axis?: number })[];
  daily: boolean;
  timeline: number[];
  fit?: boolean;
  rsi: boolean;
}) {
  // Multi-day price charts compress overnight and weekend gaps.
  const first = timeline[0];
  const last = timeline[timeline.length - 1];
  const indices = new Map(timeline.map((t, i) => [t, i]));
  const axes = [...new Set(plots.map((p) => p.axis ?? 0))];
  const rows = new Map<number, Record<string, number>>();
  plots.forEach((p, i) =>
    p.values.forEach(({ x, y }) => {
      const slot = daily ? x : indices.get(x);
      if (slot === undefined) return;
      if (!rows.has(x)) rows.set(x, { x: slot });
      rows.get(x)!["v" + i] = y;
    }),
  );
  const start = new Date(last).setUTCHours(9, 15, 0, 0);
  const stamp = (x: number) =>
    new Date(daily ? x : timeline[Math.round(x)]).toLocaleString(
      "en-GB",
      daily
        ? { timeZone: "UTC", hour: "2-digit", minute: "2-digit" }
        : { timeZone: "UTC", day: "numeric", month: "short" },
    );
  return (
    <ResponsiveContainer width="100%" height={fit ? "100%" : 160} minHeight={0}>
      <LineChart
        data={[...rows.values()].sort((a, b) => a.x - b.x)}
        margin={{ top: 8, left: 0, right: 0 }}
      >
        <XAxis
          dataKey="x"
          type="number"
          domain={
            daily
              ? [start, Math.max(last, start + 375 * 60000)]
              : [0, timeline.length - 1]
          }
          ticks={
            daily
              ? undefined
              : Array.from({ length: Math.min(5, timeline.length) }, (_, i) =>
                  Math.round(
                    (i * (timeline.length - 1)) /
                      Math.min(4, timeline.length - 1),
                  ),
                )
          }
          tickFormatter={stamp}
          minTickGap={28}
          fontSize={11}
          stroke="#909799"
          tickLine={false}
          axisLine={false}
        />
        <YAxis
          orientation="right"
          mirror
          width={58}
          fontSize={11}
          stroke="#909799"
          tickLine={false}
          axisLine={false}
          domain={rsi ? [0, 100] : ["auto", "auto"]}
          ticks={rsi ? [0, 30, 50, 70, 100] : undefined}
        />
        {axes.slice(1).map((axis) => (
          <YAxis key={axis} yAxisId={axis} hide domain={["auto", "auto"]} />
        ))}
        {rsi &&
          [30, 70].map((y) => (
            <ReferenceLine
              key={y}
              y={y}
              stroke="#cb943d"
              strokeDasharray="5 5"
            />
          ))}
        <Tooltip
          labelFormatter={(x) =>
            daily || last - first > 90 * 86400000
              ? stamp(Number(x))
              : new Date(timeline[Number(x)]).toLocaleString("en-GB", {
                  timeZone: "UTC",
                  month: "short",
                  day: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                })
          }
          formatter={(v) => Number(v).toFixed(3)}
          contentStyle={{
            background: "var(--pb-surface, Canvas)",
            borderRadius: 8,
            fontSize: 12,
          }}
        />
        {plots.map((p, i) => (
          <Line
            key={p.key}
            yAxisId={p.axis ?? 0}
            name={p.label}
            dataKey={"v" + i}
            dot={false}
            isAnimationActive={false}
            strokeWidth={p.width}
            stroke={p.color}
          />
        ))}
      </LineChart>
    </ResponsiveContainer>
  );
}

function StudyDialog({
  label,
  close,
  children,
}: {
  label: string;
  close: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="si-dialog"
      aria-label={label + " settings"}
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div>
        <header>
          <strong>{label}</strong>
          <button type="button" onClick={close} aria-label="Close settings">
            <X />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}

function Settings({ study, save }: { study: Study; save: (s: Study) => void }) {
  const [draft, set] = useState(study);
  const valid = validParams(study.key, draft.params);
  return (
    <form
      className="si-row si-settings"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) save(draft);
      }}
    >
      {Object.entries(draft.params).map(([k, v]) => (
        <label key={k}>
          {k.replaceAll("_", " ")}
          <input
            type="number"
            step="any"
            required
            value={v || ""}
            onChange={(e) =>
              set({
                ...draft,
                params: { ...draft.params, [k]: Number(e.target.value) },
              })
            }
          />
        </label>
      ))}
      <label>
        Line colour
        <input
          type="color"
          value={draft.color}
          onChange={(e) => set({ ...draft, color: e.target.value })}
        />
      </label>
      <label>
        Thickness
        <select
          value={draft.width}
          onChange={(e) => set({ ...draft, width: Number(e.target.value) })}
        >
          {[1, 2, 3, 4].map((w) => (
            <option key={w} value={w}>
              {w} px
            </option>
          ))}
        </select>
      </label>
      <button type="submit" disabled={!valid}>
        Apply
      </button>
      {!valid && (
        <span role="alert">Check positive values and period order.</span>
      )}
    </form>
  );
}

type Props = {
  expanded?: boolean;
  bars: Parameters<typeof computeStudies>[0];
  daily: boolean;
  loading: boolean;
  children: (plots: Plot[]) => ReactNode;
};
export default function StockIndicators({
  expanded = false,
  bars,
  daily,
  loading,
  children,
}: Props) {
  const [prefs, set] = useState(read);
  const { studies, favorites } = prefs;
  const [browse, show] = useState(false);
  const [edit, configure] = useState("");
  const [search, find] = useState("");
  const [category, filter] = useState("All");
  useEffect(() => {
    try {
      localStorage.setItem(storage, JSON.stringify(prefs));
    } catch {
      /* Session only. */
    }
  }, [prefs]);
  const results = useMemo(
    () => computeStudies(loading ? [] : bars, studies),
    [bars, studies, loading],
  );
  const timeline = useMemo(
    () => [...new Set(bars.map((bar) => bar.x))].sort((a, b) => a - b),
    [bars],
  );
  const overlays = useMemo(
    () => results.flatMap((r) => (r.overlay ? r.plots : [])),
    [results],
  );
  // Share an axis across instances of the same study and all its components.
  // Keep unrelated units independent without normalising tooltip values.
  const panels = results.flatMap((result, i) =>
    !result.overlay && result.plots.length
      ? [{ study: studies[i], plots: result.plots }]
      : [],
  );
  const [short, setShort] = useState(
    () => typeof window !== "undefined" && window.innerHeight < 620,
  );
  useEffect(() => {
    const resize = () => setShort(window.innerHeight < 620);
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  const autoCombine = expanded && panels.length > (short ? 1 : 3);
  const combined = (autoCombine || prefs.combined) && panels.length > 1;
  const scales = [...new Set(panels.map((p) => p.study.key))];
  if (scales.includes("rsi"))
    scales.unshift(...scales.splice(scales.indexOf("rsi"), 1));
  const combinedPlots = combined
    ? panels.flatMap(({ study, plots }) =>
        plots.map((plot) => ({
          ...plot,
          axis: scales.indexOf(study.key),
          label: [
            study.key.toUpperCase(),
            Object.values(study.params).join(", "),
            plots.length > 1 ? plot.label : "",
          ]
            .filter(Boolean)
            .join(" "),
        })),
      )
    : [];
  const matches = keys.filter(
    (k) =>
      (category === "All" ||
        (category === "Favourites"
          ? favorites.includes(k)
          : group(k) === category)) &&
      (k + " " + title(k)).toLowerCase().includes(search.trim().toLowerCase()),
  );
  const update = (s: Study) =>
    set({ ...prefs, studies: studies.map((v) => (v.id === s.id ? s : v)) });
  const browser = browse && (
    <div className="si-browser">
      <div className="si-row">
        <Search />
        <input
          autoFocus
          type="search"
          aria-label="Search indicators"
          placeholder="Search indicators"
          value={search}
          onChange={(e) => find(e.target.value)}
        />
        <select
          aria-label="Category"
          value={category}
          onChange={(e) => filter(e.target.value)}
        >
          {[
            "All",
            "Favourites",
            "Price",
            "Oscillators",
            "Volatility",
            "Volume",
          ].map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </div>
      <div className="si-list">
        {!matches.length && (
          <p>
            {category === "Favourites"
              ? "Star an indicator to save it here."
              : "No matching indicators."}
          </p>
        )}
        {matches.map((k) => (
          <div key={k} className="si-row">
            <button
              aria-label={"Favourite " + k}
              aria-pressed={favorites.includes(k)}
              onClick={() =>
                set({
                  ...prefs,
                  favorites: favorites.includes(k)
                    ? favorites.filter((v) => v !== k)
                    : [...favorites, k],
                })
              }
            >
              <Star fill={favorites.includes(k) ? "currentColor" : "none"} />
            </button>
            <button
              className="si-choice"
              onClick={() => {
                const study = create(k, studies.length);
                set({ ...prefs, studies: [...studies, study] });
                show(false);
                configure(study.id);
              }}
            >
              {title(k)}{" "}
              {title(k) !== k.toUpperCase() && "(" + k.toUpperCase() + ")"}
              <Plus />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
  return (
    <>
      {children(overlays)}
      <section
        className="stock-studies"
        aria-label="Technical indicators"
        data-panes={combined ? 1 : panels.length}
      >
        {panels.length > 1 && !autoCombine && (
          <div
            className="si-row si-layout"
            role="group"
            aria-label="Indicator layout"
          >
            {[false, true].map((value) => (
              <button
                key={String(value)}
                type="button"
                aria-pressed={combined === value}
                onClick={() => set({ ...prefs, combined: value })}
              >
                {value ? "Combined" : "Separate"}
              </button>
            ))}
            {combined && scales.length > 1 && (
              <small>
                Independent scales · Right axis {scales[0].toUpperCase()}
              </small>
            )}
          </div>
        )}
        {combined && (
          <div className="si-combined-pane">
            {autoCombine && <span className="si-legend">Combined · {scales.length > 1 ? "Right axis " : ""}{scales[0].toUpperCase()}</span>}
            <Pane
              fit={expanded}
              plots={combinedPlots}
              daily={daily}
              timeline={timeline}
              rsi={scales[0] === "rsi"}
            />
          </div>
        )}
        <div className="si-strip">
          {studies.map((s, i) => {
            const { plots, error } = results[i];
            const label = [
              s.key.toUpperCase(),
              Object.values(s.params).join(", "),
            ]
              .join(" ")
              .trim();
            const Visibility = s.hidden ? EyeOff : Eye;
            return (
              <div key={s.id} className="si-chip">
                <button
                  type="button"
                  className="si-edit"
                  aria-label={"Settings for " + label}
                  aria-haspopup="dialog"
                  onClick={() => configure(s.id)}
                  title={error || label + " settings"}
                >
                  <i style={{ background: s.color }} />
                  <strong style={{ opacity: s.hidden ? 0.55 : 1 }}>
                    {label}
                  </strong>
                  {plots.length > 0 && (
                    <span style={{ color: s.color }}>
                      {plots[0].values.at(-1)?.y.toFixed(2)}
                    </span>
                  )}
                  {!loading && error && <span>!</span>}
                  <SlidersHorizontal />
                </button>
                <button
                  type="button"
                  aria-label={(s.hidden ? "Show " : "Hide ") + label}
                  onClick={() => update({ ...s, hidden: !s.hidden })}
                >
                  <Visibility />
                </button>
                {edit === s.id && (
                  <StudyDialog label={label} close={() => configure("")}>
                    {!loading && error && <p>{error}</p>}
                    {plots.length > 1 && (
                      <div className="si-row">
                        {plots.map((p) => (
                          <span key={p.key} style={{ color: p.color }}>
                            {p.label} {p.values.at(-1)?.y.toFixed(2)}
                          </span>
                        ))}
                      </div>
                    )}
                    <Settings
                      study={s}
                      save={(v) => {
                        update(v);
                        configure("");
                      }}
                    />
                    <button
                      type="button"
                      className="si-remove"
                      onClick={() => {
                        set({
                          ...prefs,
                          studies: studies.filter((v) => v.id !== s.id),
                        });
                        configure("");
                      }}
                    >
                      Remove indicator
                    </button>
                  </StudyDialog>
                )}
              </div>
            );
          })}
        </div>
        {!combined &&
          panels.map(({ study, plots }) => (
            <div key={study.id} className="si-study">
              <div className="si-legend">
                <strong>
                  {study.key.toUpperCase()}{" "}
                  {Object.values(study.params).join(", ")}
                </strong>
                {plots.length > 1 &&
                  plots.map((p) => (
                    <span key={p.key} style={{ color: p.color }}>
                      {p.label} {p.values.at(-1)?.y.toFixed(2)}
                    </span>
                  ))}
              </div>
              <Pane
                fit={expanded}
                plots={plots}
                daily={daily}
                timeline={timeline}
                rsi={study.key === "rsi"}
              />
            </div>
          ))}
        <div className="si-row si-tools">
          <button
            className="si-add"
            aria-expanded={browse}
            onClick={() => show(!browse)}
          >
            {browse ? <X /> : <Plus />} Indicators
          </button>
          <span>
            {studies.filter((s) => !s.hidden).length} visible · {keys.length}{" "}
            studies
          </span>
        </div>
        {browse &&
          (expanded ? (
            <StudyDialog label="Indicators" close={() => show(false)}>
              {browser}
            </StudyDialog>
          ) : (
            browser
          ))}
      </section>
    </>
  );
}
