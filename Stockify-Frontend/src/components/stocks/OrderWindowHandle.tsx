import { useLayoutEffect, useRef } from "react";
import { GripHorizontal, X } from "lucide-react";

type Props = { busy: boolean; close: () => void; title: string };

export default function OrderWindowHandle({ busy, close, title }: Props) {
  const handle = useRef<HTMLButtonElement>(null);
  const drag = useRef<{ id: number; dx: number; dy: number } | null>(null);

  function move(x: number, y: number) {
    const panel = handle.current?.closest<HTMLElement>(".stock-right");
    if (!panel) return;
    const viewport = window.visualViewport;
    const left = viewport?.offsetLeft ?? 0;
    const top = viewport?.offsetTop ?? 0;
    const width = viewport?.width ?? window.innerWidth;
    const height = viewport?.height ?? window.innerHeight;
    panel.style.setProperty(
      "--ticket-height",
      Math.max(100, height - 16) + "px",
    );
    panel.style.setProperty(
      "--ticket-x",
      Math.max(left + 8, Math.min(x, left + width - panel.offsetWidth - 8)) +
        "px",
    );
    panel.style.setProperty(
      "--ticket-y",
      Math.max(top + 8, Math.min(y, top + height - panel.offsetHeight - 8)) +
        "px",
    );
  }

  useLayoutEffect(() => {
    const panel = handle.current!.closest<HTMLElement>(".stock-right")!;
    const fit = () => {
      const rect = panel.getBoundingClientRect();
      move(rect.left, rect.top);
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(panel);
    window.addEventListener("resize", fit);
    window.visualViewport?.addEventListener("resize", fit);
    window.visualViewport?.addEventListener("scroll", fit);
    handle.current?.focus({ preventScroll: true });
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", fit);
      window.visualViewport?.removeEventListener("resize", fit);
      window.visualViewport?.removeEventListener("scroll", fit);
    };
  }, []);

  return (
    <div className="ticket-toolbar">
      <button
        type="button"
        ref={handle}
        className="ticket-grip"
        aria-label={"Move " + title + " order window"}
        title="Drag to move or use arrow keys"
        onPointerDown={(e) => {
          if (!e.isPrimary || e.button !== 0) return;
          const rect = e.currentTarget
            .closest(".stock-right")!
            .getBoundingClientRect();
          drag.current = {
            id: e.pointerId,
            dx: e.clientX - rect.left,
            dy: e.clientY - rect.top,
          };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (d && d.id === e.pointerId)
            move(e.clientX - d.dx, e.clientY - d.dy);
        }}
        onKeyDown={(e) => {
          const offsets: Record<string, number[]> = {
            ArrowUp: [0, -1],
            ArrowDown: [0, 1],
            ArrowLeft: [-1, 0],
            ArrowRight: [1, 0],
          };
          const offset = offsets[e.key];
          if (!offset) return;
          e.preventDefault();
          const rect = e.currentTarget
            .closest(".stock-right")!
            .getBoundingClientRect();
          move(rect.left + offset[0] * 24, rect.top + offset[1] * 24);
        }}
      >
        <GripHorizontal size={18} />
        <span>{title}</span>
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={close}
        aria-label="Close order window"
      >
        <X size={17} />
      </button>
    </div>
  );
}
