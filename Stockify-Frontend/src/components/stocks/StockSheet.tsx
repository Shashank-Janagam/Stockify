import { useLayoutEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";

interface Props {
  title: string;
  onDismiss: () => void;
  children: ReactNode;
  busy?: boolean;
}

export default function StockSheet({ title, onDismiss, children, busy }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    const viewport = window.visualViewport;
    const fitKeyboard = () => {
      if (!viewport || viewport.scale !== 1) return;
      dialog.style.setProperty("--sheet-height", viewport.height + "px");
      dialog.style.bottom = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) + "px";
    };
    fitKeyboard();
    viewport?.addEventListener("resize", fitKeyboard);
    viewport?.addEventListener("scroll", fitKeyboard);
    return () => {
      viewport?.removeEventListener("resize", fitKeyboard);
      viewport?.removeEventListener("scroll", fitKeyboard);
      dialog.close();
    };
  }, []);

  return (
    <dialog ref={ref} className="stock-sheet" aria-label={title}
      onCancel={event => { event.preventDefault(); if (!busy) onDismiss(); }}
      onClick={event => {
        if (busy || event.target !== event.currentTarget) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (event.clientY < rect.top || event.clientX < rect.left || event.clientX > rect.right) onDismiss();
      }}>
      <header className="stock-sheet-title">
        <strong>{title}</strong>
        <button type="button" aria-label="Close" disabled={busy} onClick={onDismiss}><X size={20} /></button>
      </header>
      <div className="stock-sheet-content">{children}</div>
    </dialog>
  );
}
