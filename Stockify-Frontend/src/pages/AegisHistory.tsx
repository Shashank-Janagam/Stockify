import { useEffect, useRef, useState } from "react";
import AegisShareActions from "./AegisShareActions";
import { Archive, ArchiveRestore, ChevronRight, Copy, Ellipsis, FolderInput, Lock, LockOpen, Pencil, Pin, PinOff, Share, Trash2 } from "lucide-react";

export interface ConvMeta {
  id: string;
  title: string;
  updatedAt: string;
  pinned?: boolean;
  archived?: boolean;
  locked?: boolean;
  project?: string;
  shared?: boolean;
}

export type ChatChanges = Partial<Omit<ConvMeta, "id" | "updatedAt" | "shared">>;

interface Props {
  chats: ConvMeta[];
  activeId: string | null;
  query: string;
  streaming: boolean;
  open: (chat: ConvMeta) => void;
  remove: (chat: ConvMeta) => void;
  update: (id: string, changes: ChatChanges) => Promise<void>;
  getText: (id: string) => Promise<string>;
  createShareLink: (id: string) => Promise<string>;
  stopSharing: (id: string) => Promise<void>;
}

export default function AegisHistory({ chats, activeId, query, streaming, open, remove, update, getText, createShareLink, stopSharing }: Props) {
  const [archived, setArchived] = useState(false);
  const [project, setProject] = useState("");
  const [target, setTarget] = useState<string>();
  const [view, setView] = useState<"menu" | "rename" | "project" | "share">("menu");
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [point, setPoint] = useState({x:0, y:0});
  const popup = useRef<HTMLDialogElement>(null);
  const chat = chats.find(c => c.id === target);
  const projects = [...new Set(chats.map(c => c.project).filter((p): p is string => !!p))].sort();
  const matches = chats.filter(c => !!c.archived === archived && (!project || project === c.project)
    && c.title.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a,b) => Number(!!b.pinned) - Number(!!a.pinned));
  const close = () => { popup.current?.close(); setTarget(undefined); };

  useEffect(() => {
    if (target) popup.current?.showModal();
  }, [target]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 3000);
    return () => clearTimeout(timer);
  }, [notice]);

  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
      close();
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") close();
      else setError("Could not complete this action. Please try again.");
    } finally { setBusy(false); }
  };
  const save = (changes: ChatChanges) => {
    if (chat) run(async () => {
      await update(chat.id, changes);
      if (changes.project !== undefined) setProject(changes.project);
    });
  };
  const rename = () => {
    if (!chat || chat.locked) return;
    setValue(chat.title);
    setView("rename");
  };
  const blocked = streaming && activeId === target;
  return <>
    <div className="ac-history-head">
      <button aria-pressed={!archived} onClick={() => { setArchived(false); setProject(""); }}>Recent</button>
      <button aria-pressed={archived} onClick={() => { setArchived(true); setProject(""); }}>Archived</button>
    </div>
    {projects.length > 0 && <select className="ac-project" aria-label="Filter by project" value={project} onChange={e => setProject(e.target.value)}>
      <option value="">All projects</option>
      {projects.map(p => <option key={p}>{p}</option>)}
    </select>}
    {notice && <p role="status" className="ac-muted">{notice}</p>}
    {!matches.length && <p className="ac-muted">{query || project ? "No matching chats" : archived ? "No archived chats" : "No recent chats"}</p>}
    {matches.map(c => <div key={c.id} className="ac-chat-row">
      <button className="ac-row" aria-current={activeId === c.id ? "page" : undefined}
        disabled={streaming} title={c.title} onClick={() => open(c)}>
        <span className="ac-title">{c.title}</span>
        {c.locked && <Lock aria-label="Locked" />}
        {c.pinned && <Pin aria-label="Pinned" />}
      </button>
      <button className="ac-options" aria-label={"Options for " + c.title} aria-haspopup="dialog" aria-expanded={target === c.id}
        onClick={e => {
          const box = e.currentTarget.getBoundingClientRect();
          setPoint({x: box.left, y: box.bottom});
          setView("menu");
          setError("");
          setTarget(c.id);
        }}><Ellipsis /></button>
    </div>)}
    <dialog className="ac-chat-menu" ref={popup} aria-label="Chat options"
      style={{ left: `clamp(10px, ${point.x}px, 100vw - 260px)`, top: `clamp(10px, ${point.y}px, 100dvh - 394px)` }}
      onCancel={e => { if (busy) e.preventDefault(); else setTarget(undefined); }}
      onClick={e => { if (!busy && e.target === e.currentTarget) close(); }}
      onKeyDown={e => {
        if (!chat || busy || view !== "menu" || e.ctrlKey || e.metaKey || e.altKey) return;
        switch (e.key.toLowerCase()) {
          case "p": save({pinned: !chat.pinned}); break;
          case "r": rename(); break;
          case "a": save({archived: !chat.archived}); break;
        }
      }}>
      {chat && <fieldset disabled={busy}>
        {view === "menu" ? <>
          <button onClick={() => save({pinned: !chat.pinned})}>{chat.pinned ? <PinOff /> : <Pin />}{chat.pinned ? "Unpin" : "Pin"}<kbd>P</kbd></button>
          <button disabled={chat.locked} onClick={rename}><Pencil />Rename<kbd>R</kbd></button>
          <button disabled={blocked} onClick={() => setView("share")}><Share />{chat.shared ? "Manage public link" : "Share"}</button>
          <button disabled={blocked} onClick={() => run(async () => {
            await navigator.clipboard.writeText(await getText(chat.id));
            setNotice("Conversation copied");
          })}><Copy />Copy conversation</button>
          <hr />
          <button disabled={blocked} title="Prevent messages, renaming and deletion" onClick={() => save({locked: !chat.locked})}>
            {chat.locked ? <LockOpen /> : <Lock />}{chat.locked ? "Unlock" : "Lock"}
          </button>
          <hr />
          <button onClick={() => { setValue(chat.project || ""); setView("project"); }}><FolderInput />Move to project<ChevronRight /></button>
          <hr />
          <button onClick={() => save({archived: !chat.archived})}>{chat.archived ? <ArchiveRestore /> : <Archive />}{chat.archived ? "Unarchive" : "Archive"}<kbd>A</kbd></button>
          <button className="ac-danger" disabled={blocked || chat.locked} onClick={() => { close(); remove(chat); }}><Trash2 />Delete</button>
        </> : view === "share" ? <>
          <AegisShareActions chat={chat} createShareLink={createShareLink} stopSharing={stopSharing} />
          <button onClick={close}>Cancel</button>
        </> : <form onSubmit={e => {
          e.preventDefault();
          if (view === "project") save({project: value.trim()});
          else if (value.trim()) save({title: value.trim()});
        }}>
          <label>{view === "rename" ? "Rename chat" : "Project name"}
            <input autoFocus value={value} onChange={e => setValue(e.target.value)} required={view === "rename"}
              maxLength={view === "rename" ? 100 : 60} list={view === "project" ? "ac-projects" : undefined} />
          </label>
          {view === "project" && <>
            <datalist id="ac-projects">{projects.map(p => <option key={p} value={p} />)}</datalist>
            <p>Choose or enter a project. Clear to remove from the project.</p>
          </>}
          <button disabled={view === "rename" && !value.trim()}>Save</button>
          <button type="button" onClick={close}>Cancel</button>
        </form>}
        {busy && <p role="status">Working…</p>}
        {error && <p role="alert">{error}</p>}
      </fieldset>}
    </dialog>
  </>;
}
