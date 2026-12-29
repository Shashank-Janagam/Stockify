/* Smart viewport placement mirroring Jarvis PlainSpace + Anchor (no screenshots needed). */

export interface RectBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface AttentionPoint {
  x: number;
  y: number;
}

export interface CaptionPlacement {
  left: number;
  top: number;
  maxWidth: number;
}

interface WeightedObstacle extends RectBox {
  weight: number;
}

const PAD = 8;
const TARGET_GAP = 32;
const ASSISTANT_UI_SELECTOR = ".acall-bar, .acall-caption-wrap, .acall-slow";

function overlapArea(a: RectBox, b: RectBox): number {
  const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return w > 0 && h > 0 ? w * h : 0;
}

function toBox(r: DOMRect | RectBox): RectBox {
  if ("right" in r && "bottom" in r) {
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  }
  const d = r as DOMRect;
  return { left: d.left, top: d.top, right: d.left + d.width, bottom: d.top + d.height };
}

function inViewport(b: RectBox, vw: number, vh: number): boolean {
  return b.right > 0 && b.left < vw && b.bottom > 0 && b.top < vh && b.right - b.left >= 4 && b.bottom - b.top >= 4;
}

export function getAttentionPoint(
  recentAction: { ts: number; path: string; x: number; y: number } | null,
  pointer: AttentionPoint | null,
  currentPath: string,
  vw: number,
  vh: number
): AttentionPoint {
  // 1. Recent action point (within 4s on the same page), matching Jarvis jarvis_caption.action_point.
  if (recentAction && recentAction.path === currentPath && performance.now() - recentAction.ts < 4000) {
    return {
      x: Math.max(PAD, Math.min(vw - PAD, recentAction.x)),
      y: Math.max(PAD, Math.min(vh - PAD, recentAction.y)),
    };
  }
  // 2. Active focused input/control (keyboard users / caret focus).
  const active = document.activeElement;
  if (active && active !== document.body && !active.closest(ASSISTANT_UI_SELECTOR)) {
    const r = active.getBoundingClientRect();
    if (r.width >= 4 && r.height >= 4 && inViewport(toBox(r), vw, vh)) {
      return {
        x: Math.round(r.left + Math.min(r.width / 2, 120)),
        y: Math.round(r.top + r.height / 2),
      };
    }
  }
  // 3. Latest pointer position (where the user's eye/cursor is).
  if (pointer && pointer.x >= 0 && pointer.y >= 0 && pointer.x <= vw && pointer.y <= vh) {
    return pointer;
  }
  // 4. Default upper-center focal area.
  return { x: Math.round(vw / 2), y: Math.round(vh * 0.28) };
}

function collectDomObstacles(vw: number, vh: number): WeightedObstacle[] {
  const obstacles: WeightedObstacle[] = [];
  const push = (box: RectBox, weight: number) => {
    if (inViewport(box, vw, vh)) {
      obstacles.push({ ...box, weight });
    }
  };

  // Interactive controls, media, charts (high cost — avoid covering).
  const highPriority = document.querySelectorAll(
    'button,a[href],input,textarea,select,canvas,img,video,table,thead,tbody,tr,[role="button"],[role="tab"],[role="dialog"],dialog[open],nav,.groww-navbar,.top-nav,.order-panel,.stock-header,.pc-tab-nav'
  );
  for (const el of highPriority) {
    if (el.closest(ASSISTANT_UI_SELECTOR)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 6 || r.height < 6) continue;
    // Skip giant layout wrappers spanning most of the viewport.
    if (r.width > vw * 0.92 && r.height > vh * 0.85) continue;
    const st = window.getComputedStyle(el);
    if (st.visibility === "hidden" || st.display === "none" || parseFloat(st.opacity) < 0.05) continue;
    const weight = el.matches("canvas,video,button,input,textarea,select,dialog[open],[role=\"dialog\"]") ? 3.0 : 2.0;
    push(toBox(r), weight);
  }

  // Visible text elements (avoid covering headlines, prices, labels, or paragraphs).
  const textEls = document.querySelectorAll("h1,h2,h3,h4,p,span,label,li,td,th,div");
  let checked = 0;
  for (const el of textEls) {
    if (++checked > 600) break;
    if (el.children.length > 0 || el.closest(ASSISTANT_UI_SELECTOR)) continue;
    const text = (el.textContent || "").trim();
    if (!text) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 6 || r.height < 6 || r.width > vw * 0.95) continue;
    const st = window.getComputedStyle(el);
    if (st.visibility === "hidden" || st.display === "none" || parseFloat(st.opacity) < 0.05) continue;
    push(toBox(r), 2.5);
  }

  // Solid/bordered card panels (mild cost so completely blank canvas margins beat cards).
  const panels = document.querySelectorAll("section,article,aside,header");
  for (const el of panels) {
    if (el.closest(ASSISTANT_UI_SELECTOR)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 40 || r.height < 24 || (r.width > vw * 0.9 && r.height > vh * 0.8)) continue;
    const st = window.getComputedStyle(el);
    if (st.visibility === "hidden" || st.display === "none") continue;
    const hasBg = st.backgroundColor && st.backgroundColor !== "rgba(0, 0, 0, 0)" && st.backgroundColor !== "transparent";
    const hasBorder = parseFloat(st.borderTopWidth) > 0 || parseFloat(st.borderBottomWidth) > 0;
    if (hasBg || hasBorder) push(toBox(r), 0.35);
  }

  return obstacles;
}

export function scoreAndChoosePlacement(
  cardSize: { w: number; h: number },
  attention: AttentionPoint,
  barBox: RectBox | null,
  obstacles: WeightedObstacle[],
  vw: number,
  vh: number,
  previous?: CaptionPlacement | null
): CaptionPlacement {
  const target: RectBox = {
    left: attention.x - TARGET_GAP,
    top: attention.y - TARGET_GAP,
    right: attention.x + TARGET_GAP,
    bottom: attention.y + TARGET_GAP,
  };
  const barKeepOut: RectBox | null = barBox
    ? {
        left: barBox.left - 8,
        top: barBox.top - 8,
        right: barBox.right + 8,
        bottom: barBox.bottom + 8,
      }
    : null;

  let best: { cost: number; placement: CaptionPlacement } | null = null;
  const scales = [1.0, 0.84];

  for (const scale of scales) {
    const w = Math.max(110, Math.min(vw - 2 * PAD, Math.round(cardSize.w * scale)));
    const h = Math.max(40, Math.min(vh - 2 * PAD, Math.round(cardSize.h * scale)));
    const maxX = Math.max(PAD, vw - w - PAD);
    const maxY = Math.max(PAD, vh - h - PAD);
    const area = Math.max(1, w * h);

    // Seed candidate grid with preferred sides around attention point + viewport edges + uniform grid.
    const xsSet = new Set<number>([
      PAD,
      maxX,
      Math.round((PAD + maxX) / 2),
      Math.round(Math.max(PAD, Math.min(maxX, attention.x - w / 2))),
      Math.round(Math.max(PAD, Math.min(maxX, attention.x + TARGET_GAP))),
      Math.round(Math.max(PAD, Math.min(maxX, attention.x - w - TARGET_GAP))),
    ]);
    const ysSet = new Set<number>([
      PAD,
      maxY,
      Math.round(Math.max(PAD, Math.min(maxY, attention.y + TARGET_GAP))),
      Math.round(Math.max(PAD, Math.min(maxY, attention.y - h - TARGET_GAP))),
      Math.round(Math.max(PAD, Math.min(maxY, attention.y - h / 2))),
    ]);
    if (previous) {
      xsSet.add(Math.max(PAD, Math.min(maxX, previous.left)));
      ysSet.add(Math.max(PAD, Math.min(maxY, previous.top)));
    }
    const stepX = Math.max(36, Math.round((maxX - PAD) / 10));
    const stepY = Math.max(28, Math.round((maxY - PAD) / 10));
    for (let x = PAD; x <= maxX; x += stepX) xsSet.add(x);
    for (let y = PAD; y <= maxY; y += stepY) ysSet.add(y);

    const xs = Array.from(xsSet);
    const ys = Array.from(ysSet);

    let foundClear = false;
    for (const y of ys) {
      for (const x of xs) {
        const rect: RectBox = { left: x, top: y, right: x + w, bottom: y + h };
        const barHit = barKeepOut ? overlapArea(rect, barKeepOut) : 0;
        const targetHit = overlapArea(rect, target);

        let obsCost = 0;
        let hitAny = false;
        for (const obs of obstacles) {
          const ov = overlapArea(rect, obs);
          if (ov > 0) {
            hitAny = true;
            obsCost += (ov / area) * obs.weight;
          }
        }

        // Strongly avoid the assistant control bar and the exact point the user is looking at.
        const keepOutPenalty = (barHit > 0 ? 40 + (barHit / area) * 40 : 0) + (targetHit > 0 ? 25 + (targetHit / area) * 25 : 0);
        // Any empty margin beats covering even one small button/word (matching Jarvis PlainSpace).
        const occupiedPenalty = hitAny ? 0.35 : 0;
        // Prefer plain space closest to where the user's eye/cursor is.
        const cx = x + w / 2;
        const cy = y + h / 2;
        const dist = (Math.abs(cx - attention.x) / Math.max(1, vw)) + (Math.abs(cy - attention.y) / Math.max(1, vh));
        const scalePenalty = scale < 1 ? 0.12 : 0;
        const cost = keepOutPenalty + occupiedPenalty + obsCost * 3.0 + dist * 0.25 + scalePenalty;

        if (best === null || cost < best.cost) {
          best = {
            cost,
            placement: { left: Math.round(x), top: Math.round(y), maxWidth: Math.round(w) },
          };
        }
        if (barHit === 0 && targetHit === 0 && !hitAny) {
          foundClear = true;
        }
      }
    }
    if (foundClear) break;
  }

  return best?.placement ?? { left: PAD, top: Math.max(PAD, vh - cardSize.h - PAD), maxWidth: Math.min(cardSize.w, vw - 2 * PAD) };
}

export function chooseCaptionPlacement(
  textLength: number,
  attention: AttentionPoint,
  barBox: RectBox | null,
  previous?: CaptionPlacement | null
): CaptionPlacement {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  // Reserve width/height based on expected reply size so streamed words stay anchored without flipping.
  const baseMaxW = Math.min(390, Math.max(180, vw - 44));
  const estW = Math.min(baseMaxW, Math.max(160, Math.round(textLength * 8.2 + 54)));
  const charsPerLine = Math.max(18, Math.floor((estW - 50) / 7.8));
  const estLines = Math.max(1, Math.min(4, Math.ceil(Math.max(1, textLength) / charsPerLine)));
  const estH = estLines * 20 + 22;

  const obstacles = collectDomObstacles(vw, vh);
  return scoreAndChoosePlacement({ w: estW, h: estH }, attention, barBox, obstacles, vw, vh, previous);
}
