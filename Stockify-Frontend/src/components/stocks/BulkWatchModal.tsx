/**
 * BulkWatchModal.tsx
 * Simple "Set Alert" small popup driven purely by user prompt input.
 */
import { useState, useEffect } from "react";
import { X, Loader2, Bell } from "lucide-react";
import "../../Styles/bulkWatchModal.css";

interface BulkWatchModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialBasketId?: string;
  initialSymbols?: string[];
  onCreated?: () => void;
}

const MONITOR_URL =
  (import.meta as any).env?.VITE_MONITOR_URL ?? "http://localhost:8001";
const BACKEND_URL =
  (import.meta as any).env?.VITE_HOST_ADDRESS ?? "";

export default function BulkWatchModal({
  isOpen,
  onClose,
  initialSymbols = [],
  onCreated,
}: BulkWatchModalProps) {
  const [promptText, setPromptText] = useState("");
  const [userProfile, setUserProfile] = useState<any>(null);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);

  useEffect(() => {
    if (!isOpen) {
      setPromptText("");
      setFeedback(null);
      return;
    }

    fetch(`${BACKEND_URL}/api/user/profile`, { credentials: "include" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data) setUserProfile(data);
      })
      .catch(() => {});
  }, [isOpen]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = promptText.trim();
    if (!text) {
      setFeedback({ type: "error", text: "Please enter your alert prompt." });
      return;
    }

    setSubmitting(true);
    setFeedback(null);

    let parsed: any = null;
    try {
      const parseRes = await fetch(`${MONITOR_URL}/api/watchers/bulk/parse-prompt`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: text, user_id: userProfile?.id }),
      });
      if (parseRes.ok) {
        parsed = await parseRes.json();
      }
    } catch {
      // Fallback
    }

    const payload = {
      basket_id: "custom",
      symbols: initialSymbols,
      preset: parsed?.preset || "daily_move",
      threshold_pct: parsed?.threshold_pct || 5.0,
      prompt: text,
      name: parsed?.name || `Alert · ${text.slice(0, 32)}`,
      notify_inapp: true,
      notify_telegram: true,
      notify_whatsapp: false,
      notify_email: true,
      email: userProfile?.email,
      whatsapp_number: userProfile?.mobile,
      telegram_chat_id: userProfile?.telegram_chat_id,
      user_id: userProfile?.id || userProfile?.userId || userProfile?.uid,
      cooldown_sec: 300,
    };

    try {
      const res = await fetch(`${MONITOR_URL}/api/watchers/bulk`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || "Failed to set alert");
      }

      setFeedback({
        type: "success",
        text: "Alert set successfully!",
      });

      setTimeout(() => {
        onCreated?.();
        onClose();
      }, 700);
    } catch (err: any) {
      setFeedback({
        type: "error",
        text: err?.message || "Failed to connect to alert service",
      });
    } finally {
      setSubmitting(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="bwm-overlay" onClick={onClose}>
      <div className="bwm-modal" onClick={(e) => e.stopPropagation()}>
        {/* Header - Simple title and close button only */}
        <div className="bwm-header">
          <div className="bwm-title-row">
            <Bell size={18} className="bwm-bell-icon" />
            <h2 className="bwm-title">Set Alert</h2>
          </div>
          <button className="bwm-close-btn" onClick={onClose} type="button">
            <X size={16} />
          </button>
        </div>

        {/* Modal Body: Just the prompt input */}
        <form onSubmit={handleSubmit} className="bwm-body">
          <textarea
            rows={3}
            value={promptText}
            onChange={(e) => setPromptText(e.target.value)}
            placeholder="e.g. Alert me if price drops by 5% or rises above ₹2,500"
            className="bwm-textarea"
            autoFocus
            disabled={submitting}
          />

          {feedback && (
            <div className={`bwm-feedback ${feedback.type}`}>
              {feedback.text}
            </div>
          )}

          {/* Footer Actions */}
          <div className="bwm-footer">
            <button
              type="button"
              className="bwm-btn-cancel"
              onClick={onClose}
              disabled={submitting}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="bwm-btn-submit"
              disabled={submitting || !promptText.trim()}
            >
              {submitting ? (
                <>
                  <Loader2 size={14} className="bwm-spinner" /> Setting…
                </>
              ) : (
                "Set Alert"
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
