/* Direct in-page DOM controller mirroring Jarvis CDP tools (no screenshots or mouse hijacking). */

export interface DomItem {
  id: number;
  tag: string;
  role: string;
  label: string;
  disabled: boolean;
  x: number;
  y: number;
  selected?: string;
  option_count?: number;
}

export interface DomSnapshotResult {
  ok: boolean;
  title: string;
  url: string;
  path: string;
  items: DomItem[];
  text_excerpt: string;
  scroll: {
    y: number;
    max_y: number;
    can_down: boolean;
    can_up: boolean;
    below_fold: number;
  };
  elapsed_ms: number;
}

const NATIVE_INTERACTIVE_SELECTOR = [
  "button",
  "input",
  "textarea",
  "select",
  "summary",
  '[role="button"]',
  '[role="searchbox"]',
  '[role="textbox"]',
  '[role="tab"]',
  '[role="switch"]',
  '[role="option"]',
  '[role="link"]',
  '[role="menuitem"]',
  '[contenteditable="true"]',
  "a[href]",
].join(",");

const BROAD_CLICKABLE_SELECTOR = [
  NATIVE_INTERACTIVE_SELECTOR,
  "span",
  "div",
  "tr",
  "td",
  "li",
  "label",
  "[tabindex]",
].join(",");

const ASSISTANT_UI_SELECTOR = ".acall-bar, .acall-caption-wrap, .acall-slow";

function isAssistantElement(el: Element): boolean {
  return Boolean(el.closest(ASSISTANT_UI_SELECTOR));
}

function isPasswordField(el: Element): boolean {
  return el instanceof HTMLInputElement && el.type.toLowerCase() === "password";
}

function reactProps(el: Element): Record<string, unknown> | null {
  for (const key of Object.keys(el)) {
    if (key.startsWith("__reactProps$")) {
      const val = (el as unknown as Record<string, unknown>)[key];
      return val && typeof val === "object" ? (val as Record<string, unknown>) : null;
    }
  }
  return null;
}

function hasReactInteractiveHandler(el: Element): boolean {
  const props = reactProps(el);
  if (!props) return false;
  return (
    typeof props.onClick === "function" ||
    typeof props.onPointerDown === "function" ||
    typeof props.onMouseDown === "function"
  );
}

function isInteractiveCandidate(el: Element): boolean {
  if (el.matches(NATIVE_INTERACTIVE_SELECTOR)) return true;
  if (el.hasAttribute("tabindex") && el.getAttribute("tabindex") !== "-1") return true;
  if (hasReactInteractiveHandler(el)) return true;
  return false;
}

function elementLabel(el: Element): string {
  const htmlEl = el as HTMLElement & { value?: string };
  const safeVal = isPasswordField(el) ? "" : (typeof htmlEl.value === "string" ? htmlEl.value : "");
  const imgAlt = el.querySelector("img")?.getAttribute("alt") || "";
  const svgTitle = el.querySelector("svg title")?.textContent || "";
  return (
    el.getAttribute("aria-label") ||
    el.getAttribute("placeholder") ||
    el.getAttribute("title") ||
    htmlEl.innerText ||
    el.getAttribute("name") ||
    imgAlt ||
    svgTitle ||
    safeVal ||
    ""
  )
    .replace(/\s+/g, " ")
    .trim();
}

function isVisible(el: Element): boolean {
  const r = el.getBoundingClientRect();
  if (r.width < 4 || r.height < 4) return false;
  const st = window.getComputedStyle(el);
  return st.visibility !== "hidden" && st.display !== "none" && parseFloat(st.opacity) >= 0.05;
}

function isOversizedContainer(el: Element, r: DOMRect): boolean {
  if (el === document.body || el === document.documentElement) return true;
  if (el.matches(NATIVE_INTERACTIVE_SELECTOR)) return false;
  // Skip huge click-outside backdrop/layout wrappers that attach onClick.
  if (r.width >= window.innerWidth * 0.85 && r.height >= window.innerHeight * 0.7) return true;
  const textLen = ((el as HTMLElement).innerText || "").length;
  return textLen > 260;
}

function collectOrderedElements(): Element[] {
  const groups: Element[][] = [[], [], []];
  const seen = new Set<Element>();
  const addFrom = (root: ParentNode, bucket: number) => {
    for (const el of root.querySelectorAll(BROAD_CLICKABLE_SELECTOR)) {
      if (seen.has(el) || isAssistantElement(el)) continue;
      if (!isInteractiveCandidate(el)) continue;
      seen.add(el);
      groups[bucket].push(el);
    }
  };
  // Prioritize open dialogs/overlays first, then page body, then navbar/chrome.
  document.querySelectorAll('dialog[open], [role="dialog"], .search-overlay, .profile-dropdown').forEach((d) => addFrom(d, 0));
  document.querySelectorAll(".top-nav, .stock-page, main, .page-content, .pc-tab-nav").forEach((r) => addFrom(r, 1));
  addFrom(document, 2);
  return [...groups[0], ...groups[1], ...groups[2]];
}

function findTargetElement(target: string | number, index: number, selector?: string): Element | null {
  const clean = String(target ?? "").trim();
  if (!clean) return null;
  const numMatch = clean.match(/^#?(\d+)$/);
  if (numMatch) {
    const byId = document.querySelector(`[data-pb-dom-id="${numMatch[1]}"]`);
    if (byId && !isAssistantElement(byId)) return byId;
  }

  const needle = clean.toLowerCase();
  const pool = selector
    ? Array.from(document.querySelectorAll(selector)).filter((el) => !isAssistantElement(el) && isVisible(el))
    : collectOrderedElements().filter((el) => {
        if (!isVisible(el)) return false;
        return !isOversizedContainer(el, el.getBoundingClientRect());
      });

  const hits = pool.filter((el) => elementLabel(el).toLowerCase().includes(needle));
  hits.sort((a, b) => {
    const al = elementLabel(a).toLowerCase();
    const bl = elementLabel(b).toLowerCase();
    const exactDiff = (al === needle ? 0 : 1) - (bl === needle ? 0 : 1);
    if (exactDiff !== 0) return exactDiff;
    const prefixDiff = (al.startsWith(needle) ? 0 : 1) - (bl.startsWith(needle) ? 0 : 1);
    if (prefixDiff !== 0) return prefixDiff;
    const nativeDiff = (a.matches(NATIVE_INTERACTIVE_SELECTOR) ? 0 : 1) - (b.matches(NATIVE_INTERACTIVE_SELECTOR) ? 0 : 1);
    if (nativeDiff !== 0) return nativeDiff;
    return al.length - bl.length;
  });
  return hits[Math.max(0, (index || 1) - 1)] || null;
}

function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
      ? window.HTMLSelectElement.prototype
      : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (setter) setter.call(el, value);
  else el.value = value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

function triggerClick(el: HTMLElement) {
  const props = reactProps(el);
  const onlyPointerOrMouse =
    props &&
    typeof props.onClick !== "function" &&
    (typeof props.onPointerDown === "function" || typeof props.onMouseDown === "function");

  if (onlyPointerOrMouse) {
    el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }));
    el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    el.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, cancelable: true, button: 0 }));
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0 }));
  }
  el.click();
}

function waitDomSettle(ms = 140): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

const LOADING_SELECTOR = ".funds-skeleton, .loading-shimmer-block, .groww-dot, [aria-busy=\"true\"]";

export async function waitForScreenReady(maxMs = 1500): Promise<void> {
  const deadline = performance.now() + maxMs;
  // Give React one frame after navigation to mount loaders before checking.
  await waitDomSettle(80);
  while (performance.now() < deadline) {
    const loaders = Array.from(document.querySelectorAll(LOADING_SELECTOR)).filter(
      (el) => !isAssistantElement(el) && isVisible(el)
    );
    if (loaders.length === 0) return;
    await waitDomSettle(100);
  }
}

export function domSnapshot(maxItems = 100): DomSnapshotResult {
  const t0 = performance.now();
  const limit = Math.max(10, Math.min(180, Number(maxItems) || 100));
  const ordered = collectOrderedElements();
  const items: DomItem[] = [];
  let nid = 1;
  let belowFold = 0;

  for (const el of ordered) {
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) continue;
    if (isOversizedContainer(el, r)) continue;
    if (r.top > window.innerHeight) {
      belowFold++;
      continue;
    }
    if (items.length >= limit) continue;
    if (r.bottom < 0 || r.right < 0 || r.left > window.innerWidth) continue;
    const st = window.getComputedStyle(el);
    if (st.visibility === "hidden" || st.display === "none" || parseFloat(st.opacity) < 0.05) continue;

    const rawLabel = elementLabel(el);
    const isInput = el.tagName === "INPUT" || el.tagName === "TEXTAREA";
    if (!rawLabel && !isInput) continue;

    const htmlEl = el as HTMLInputElement;
    const entry: DomItem = {
      id: nid,
      tag: el.tagName.toLowerCase(),
      role: (el.getAttribute("role") || htmlEl.type || "").toLowerCase(),
      label: rawLabel.slice(0, 90),
      disabled: Boolean(htmlEl.disabled || el.getAttribute("aria-disabled") === "true"),
      x: Math.round(r.left + r.width / 2),
      y: Math.round(r.top + r.height / 2),
    };
    if (el instanceof HTMLSelectElement && el.options) {
      entry.option_count = el.options.length;
      const sel = el.options[el.selectedIndex];
      entry.selected = sel ? (sel.text || "").trim().slice(0, 50) : "";
    }
    el.setAttribute("data-pb-dom-id", String(nid));
    items.push(entry);
    nid++;
  }

  const se = document.scrollingElement || document.documentElement || document.body;
  const sy = Math.round(se ? se.scrollTop : window.scrollY || 0);
  const maxY = Math.max(0, Math.round((se ? se.scrollHeight : 0) - window.innerHeight));
  const contentRoot = (document.querySelector(".stock-page, .funds-page, main, .page-content") || document.body) as HTMLElement;
  const excerpt = (contentRoot?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 900);

  return {
    ok: true,
    title: document.title || "",
    url: location.href,
    path: location.pathname,
    items,
    text_excerpt: excerpt,
    scroll: {
      y: sy,
      max_y: maxY,
      can_down: sy + 8 < maxY || belowFold > 0,
      can_up: sy > 8,
      below_fold: belowFold,
    },
    elapsed_ms: Math.round((performance.now() - t0) * 10) / 10,
  };
}

export async function domClick(target: string | number, index = 1): Promise<Record<string, unknown>> {
  const t0 = performance.now();
  const clean = String(target ?? "").trim();
  if (!clean) return { ok: false, error: "Missing target id or label." };

  const el = findTargetElement(clean, Math.max(1, Number(index) || 1));
  if (!el || !(el instanceof HTMLElement)) {
    return { ok: false, error: `Element not found: ${clean}` };
  }
  if ((el as HTMLButtonElement).disabled || el.getAttribute("aria-disabled") === "true") {
    return { ok: false, error: `Element is disabled: ${elementLabel(el).slice(0, 60)}` };
  }

  el.scrollIntoView({ block: "center", inline: "center" });
  const r = el.getBoundingClientRect();
  const label = elementLabel(el).slice(0, 90);
  const prevPath = location.pathname;
  triggerClick(el);
  await waitDomSettle(140);
  const snap = domSnapshot(80);

  return {
    ok: true,
    clicked: label,
    tag: el.tagName.toLowerCase(),
    navigated: location.pathname !== prevPath,
    path: location.pathname,
    title: document.title,
    point: { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) },
    dom_items: snap.items.slice(0, 65),
    text_excerpt: snap.text_excerpt,
    elapsed_ms: Math.round((performance.now() - t0) * 10) / 10,
  };
}

export async function domType(
  text: string,
  target = "",
  pressEnter = false
): Promise<Record<string, unknown>> {
  const t0 = performance.now();
  const value = String(text ?? "");
  const clean = String(target ?? "").trim();
  const inputSelector = 'input,textarea,[role="searchbox"],[role="textbox"],[contenteditable="true"]';

  let el: Element | null = null;
  if (clean) {
    el = findTargetElement(clean, 1, inputSelector);
  } else if (document.activeElement && !isAssistantElement(document.activeElement)) {
    el = document.activeElement;
  }

  if (!el || !(el instanceof HTMLElement)) {
    return { ok: false, error: clean ? `Input not found: ${clean}` : "No focused input element." };
  }
  if (isPasswordField(el)) {
    return { ok: false, error: "Refusing to type into a password field." };
  }

  el.scrollIntoView({ block: "center", inline: "center" });
  const tr = el.getBoundingClientRect();
  el.focus();

  if (el.isContentEditable) {
    el.textContent = value;
    el.dispatchEvent(new InputEvent("input", { bubbles: true, data: value }));
  } else if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    setNativeValue(el, value);
  } else {
    return { ok: false, error: `Target is not an editable field (${el.tagName.toLowerCase()}).` };
  }

  if (pressEnter) {
    const downEv = new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true, cancelable: true });
    el.dispatchEvent(downEv);
    el.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
    if (!downEv.defaultPrevented && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && el.form) {
      el.form.requestSubmit?.();
    }
  }

  await waitDomSettle(140);
  const snap = domSnapshot(80);

  return {
    ok: true,
    typed: value,
    tag: el.tagName.toLowerCase(),
    label: elementLabel(el).slice(0, 60),
    pressed_enter: Boolean(pressEnter),
    path: location.pathname,
    point: { x: Math.round(tr.left + tr.width / 2), y: Math.round(tr.top + tr.height / 2) },
    dom_items: snap.items.slice(0, 65),
    elapsed_ms: Math.round((performance.now() - t0) * 10) / 10,
  };
}

export async function domSelect(
  optionText: string,
  target = ""
): Promise<Record<string, unknown>> {
  const t0 = performance.now();
  const want = String(optionText ?? "").trim();
  if (!want) return { ok: false, error: "option_text is required." };

  let el: Element | null = null;
  const clean = String(target ?? "").trim();
  if (clean) {
    el = findTargetElement(clean, 1, "select");
  }
  if (!(el instanceof HTMLSelectElement)) {
    const selects = Array.from(document.querySelectorAll("select")).filter(
      (s) => !isAssistantElement(s) && isVisible(s)
    );
    const wl = want.toLowerCase();
    el =
      selects.find((s) =>
        Array.from(s.options).some(
          (o) => (o.text || "").trim().toLowerCase() === wl || (o.value || "").trim().toLowerCase() === wl
        )
      ) ||
      selects[0] ||
      null;
  }
  if (!(el instanceof HTMLSelectElement)) {
    return { ok: false, error: "Select dropdown not found." };
  }

  const opts = Array.from(el.options);
  const wl = want.toLowerCase();
  const match =
    opts.find((o) => (o.text || "").trim().toLowerCase() === wl || (o.value || "").trim().toLowerCase() === wl) ||
    opts.find((o) => (o.text || "").trim().toLowerCase().includes(wl));

  if (!match) {
    return {
      ok: false,
      error: `Option not found: ${want}`,
      available: opts.slice(0, 20).map((o) => (o.text || "").trim()),
    };
  }
  if (match.disabled) {
    return { ok: false, error: `Option disabled: ${match.text}` };
  }

  el.scrollIntoView({ block: "center", inline: "center" });
  const sr = el.getBoundingClientRect();
  setNativeValue(el, match.value);
  await waitDomSettle(100);
  const snap = domSnapshot(60);

  return {
    ok: true,
    selected: (match.text || "").trim(),
    value: match.value,
    dropdown: elementLabel(el).slice(0, 60),
    point: { x: Math.round(sr.left + sr.width / 2), y: Math.round(sr.top + sr.height / 2) },
    dom_items: snap.items.slice(0, 50),
    elapsed_ms: Math.round((performance.now() - t0) * 10) / 10,
  };
}

export async function domScroll(
  direction = "down",
  amount = 520,
  target = ""
): Promise<Record<string, unknown>> {
  const t0 = performance.now();
  const d = String(direction || "down").trim().toLowerCase();
  const px = Math.max(120, Math.min(2000, Math.abs(Number(amount) || 520)));
  let dx = 0;
  let dy = 0;
  if (d.startsWith("u")) dy = -px;
  else if (d.startsWith("l")) dx = -px;
  else if (d.startsWith("r")) dx = px;
  else dy = px;

  const isScrollable = (el: Element): boolean => {
    if (isAssistantElement(el)) return false;
    const st = window.getComputedStyle(el);
    const vert = dy !== 0 && el.scrollHeight > el.clientHeight + 8 && /(auto|scroll|overlay)/.test(st.overflowY);
    const horiz = dx !== 0 && el.scrollWidth > el.clientWidth + 8 && /(auto|scroll|overlay)/.test(st.overflowX);
    return vert || horiz;
  };

  let box: Element | null = null;
  if (target) {
    const needle = String(target).toLowerCase();
    box =
      Array.from(document.querySelectorAll("*")).find(
        (e) =>
          isScrollable(e) &&
          `${e.getAttribute("aria-label") || ""} ${e.id || ""} ${typeof e.className === "string" ? e.className : ""}`
            .toLowerCase()
            .includes(needle)
      ) || null;
  }
  if (!box) {
    const se = document.scrollingElement || document.documentElement;
    if (
      se &&
      ((dy !== 0 && se.scrollHeight > window.innerHeight + 8) ||
        (dx !== 0 && se.scrollWidth > window.innerWidth + 8))
    ) {
      box = se;
    } else {
      let bestArea = 0;
      for (const el of document.querySelectorAll('main,section,div,[role="main"],[role="region"]')) {
        if (!isScrollable(el)) continue;
        const r = el.getBoundingClientRect();
        const area = r.width * r.height;
        if (area > bestArea) {
          bestArea = area;
          box = el;
        }
      }
    }
  }
  if (!box) {
    return { ok: false, scrolled: false, error: "No scrollable area found." };
  }

  const beforeY = Math.round(box.scrollTop);
  const beforeX = Math.round(box.scrollLeft);
  box.scrollBy({ left: dx, top: dy, behavior: "instant" });
  const afterY = Math.round(box.scrollTop);
  const afterX = Math.round(box.scrollLeft);
  await waitDomSettle(100);
  const snap = domSnapshot(80);

  return {
    ok: true,
    scrolled: afterY !== beforeY || afterX !== beforeX,
    before_y: beforeY,
    after_y: afterY,
    before_x: beforeX,
    after_x: afterX,
    scroll: snap.scroll,
    dom_items: snap.items.slice(0, 60),
    elapsed_ms: Math.round((performance.now() - t0) * 10) / 10,
  };
}

export async function runDomAction(
  action: string,
  args: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
  switch (action) {
    case "dom_snapshot":
      await waitForScreenReady(Number(args.wait_ms) || 1200);
      return domSnapshot(Number(args.max_items) || 100) as unknown as Record<string, unknown>;
    case "dom_click":
      return domClick(String(args.target ?? ""), Number(args.index) || 1);
    case "dom_type":
      return domType(String(args.text ?? ""), String(args.target ?? ""), Boolean(args.press_enter));
    case "dom_select":
      return domSelect(String(args.option_text ?? ""), String(args.target ?? ""));
    case "dom_scroll":
      return domScroll(String(args.direction ?? "down"), Number(args.amount) || 520, String(args.target ?? ""));
    default:
      return { ok: false, error: `Unknown DOM action: ${action}` };
  }
}

export function formatDomContextSummary(maxItems = 80): string {
  const snap = domSnapshot(maxItems);
  const compactItems = snap.items
    .map((it) => {
      const meta = it.role ? `:${it.role}` : "";
      const sel = it.selected ? ` [selected=${it.selected}]` : "";
      const dis = it.disabled ? " (disabled)" : "";
      return `[${it.id}] ${it.tag}${meta} "${it.label}"${sel}${dis}`;
    })
    .join("; ");
  return `${snap.text_excerpt.slice(0, 320)}\nInteractive DOM: ${compactItems}`.slice(0, 3800);
}
