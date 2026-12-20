import { useState } from "react";
import { Copy, Link2, Link2Off, Share } from "lucide-react";
import type { ConvMeta } from "./AegisHistory";

type Props = {
  chat: ConvMeta;
  createShareLink: (id: string) => Promise<string>;
  stopSharing: (id: string) => Promise<void>;
};

export default function AegisShareActions({ chat, createShareLink, stopSharing }: Props) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");

  async function run(action: "copy" | "share" | "disable") {
    if (busy) return;
    setBusy(true);
    setNotice("");
    try {
      if (action === "disable") {
        await stopSharing(chat.id);
        setUrl("");
        setNotice("Public link disabled.");
        return;
      }
      if (action === "share") {
        await navigator.share({ title: chat.title, url });
        return;
      }
      const link = url || await createShareLink(chat.id);
      setUrl(link);
      try {
        await navigator.clipboard.writeText(link);
        setNotice("Public link copied.");
      } catch {
        setNotice("Select the link above to copy it.");
      }
    } catch (error) {
      if (!(error instanceof Error && error.name === "AbortError")) {
        setNotice("Sharing failed. Please try again.");
      }
    } finally {
      setBusy(false);
    }
  }

  return <div className="ac-share-actions">
    <p>{chat.shared
      ? "Anyone with the link can read the saved snapshot. To include newer messages, stop sharing and create a new link."
      : "Anyone with the link can read this chat’s title and current messages. Check for personal details first. Future messages and interactive cards stay private."}</p>
    {url && <input readOnly aria-label="Public chat link" value={url} onFocus={e => e.currentTarget.select()} />}
    <button className="ac-row" disabled={busy} onClick={() => run("copy")}>
      {chat.shared ? <Copy /> : <Link2 />}{chat.shared ? "Copy public link" : "Create public link"}
    </button>
    {url && typeof navigator.share === "function" &&
      <button className="ac-row" disabled={busy} onClick={() => run("share")}><Share />Share link…</button>}
    {chat.shared && <button className="ac-row" disabled={busy} onClick={() => run("disable")}><Link2Off />Stop sharing</button>}
    {(busy || notice) && <p role="status">{busy ? "Working…" : notice}</p>}
  </div>;
}
