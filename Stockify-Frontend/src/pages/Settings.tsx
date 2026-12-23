import { useContext, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { updateProfile } from "firebase/auth";
import { browserSupportsWebAuthn, startRegistration } from "@simplewebauthn/browser";
import { Bell, ChevronDown, Fingerprint, LogOut, Pencil, Trash2, X } from "lucide-react";
import { useTaara } from "../components/aegis/TaaraProvider";
import { TaaraVoiceSelect } from "../components/aegis/TaaraVoice";
import { AuthContext } from "../auth/AuthProvider";
import {
  isPushSupported,
  isDevicePushSubscribed,
  subscribeToDevicePush,
  unsubscribeFromDevicePush,
  sendTestDevicePush,
} from "../utils/webPush";
import scene from "../Styles/settings/mumbai.svg";
import laptop from "../Styles/settings/laptop.svg";
import mail from "../Styles/settings/mail.svg";
import whatsapp from "../Styles/settings/wa.svg";
import telegram from "../Styles/settings/tg.svg";
import "../Styles/settings/settings.css";

interface Profile {
  mobile: string | null;
  telegram_chat_id: string | null;
  notify_email: boolean;
  notify_whatsapp: boolean;
  notify_telegram: boolean;
}

interface Passkey {
  id: string;
  label: string;
  created_at: string;
  last_used_at: string | null;
}

const dialogs = {
  name: ["Edit profile", "Save changes"],
  mobile: ["Change mobile number", "Save number"],
  remove: ["Remove passkey?", "Remove"],
  unlink: ["Unlink Telegram?", "Unlink"],
  link: ["Link Telegram", "Check connection"],
  logout: ["Log out?", "Log out"],
};
type Action = keyof typeof dialogs;
const channels = [
  ["notify_email", "Email", mail],
  ["notify_whatsapp", "WhatsApp", whatsapp],
  ["notify_telegram", "Telegram", telegram],
] as const;

async function request(path: string, method = "GET", body?: unknown) {
  const res = await fetch((import.meta.env.VITE_HOST_ADDRESS || "") + "/api/" + path, {
    credentials: "include", method,
    ...(body !== undefined && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Request failed. Please try again.");
  return data;
}

export default function Settings() {
  const taara = useTaara();
  const { user, logout } = useContext(AuthContext);
  const navigate = useNavigate();
  const [profile, setProfile] = useState<Profile>();
  const [keys, setKeys] = useState<Passkey[]>([]);
  const [selected, setSelected] = useState("");
  const [label, setLabel] = useState("");
  const [action, setAction] = useState<Action>();
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [retry, setRetry] = useState(0);
  const [pushEnabled, setPushEnabled] = useState(false);
  const [pushNote, setPushNote] = useState("");
  const pushSupported = isPushSupported();
  const modal = useRef<HTMLDialogElement>(null);
  const key = keys.find(k => k.id === selected) || keys[0];
  const supported = browserSupportsWebAuthn();

  useEffect(() => {
    if (!user) return;
    let active = true;
    isDevicePushSubscribed().then(ok => { if (active) setPushEnabled(ok); }).catch(() => {});
    Promise.allSettled([request("user/profile"), request("passkeys")]).then(([account, devices]) => {
      if (!active) return;
      if (account.status === "fulfilled") setProfile(account.value);
      if (devices.status === "fulfilled") setKeys(devices.value.passkeys);
      setLoadError(account.status === "rejected" ? "Could not load settings." :
        devices.status === "rejected" ? "Could not load passkeys." : "");
    });
    return () => { active = false; };
  }, [user, retry]);

  useEffect(() => {
    if (action) modal.current?.showModal();
    else modal.current?.close();
  }, [action]);

  if (!user) return <p>Please log in to view settings.</p>;
  const name = user.displayName || "Trader";
  const photo = user.photoURL || user.providerData.find(p => p.providerId === "google.com")?.photoURL;
  const [local, domain] = (user.email || "").split("@");
  const mobile = profile?.mobile || "";
  const linked = !!profile?.telegram_chat_id;
  const bot = import.meta.env.VITE_TELEGRAM_BOT_USERNAME || "PaperBull_bot";

  function open(next: Action) {
    setError("");
    setValue(next === "name" ? name : next === "mobile" ? mobile : "");
    setAction(next);
  }

  async function run(task: string, work: () => Promise<void>) {
    if (busy) return;
    setBusy(task);
    setError("");
    try {
      await work();
      setAction(undefined);
    } catch (e) {
      setError(e instanceof Error && e.name === "NotAllowedError" ? "Passkey setup was cancelled or timed out." :
        e instanceof Error ? e.message : "Please try again.");
    } finally {
      setBusy("");
    }
  }

  const confirm = () => run("dialog", async () => {
    if (action === "logout") {
      await logout();
      navigate("/", { replace: true });
    } else if (action === "name") {
      if (!value.trim()) throw new Error("Enter a display name.");
      await updateProfile(user, { displayName: value.trim() });
    } else if (action === "remove") {
      await request("passkeys/" + encodeURIComponent(key.id), "DELETE");
      setKeys(keys.filter(k => k.id !== key.id));
    } else if (profile && action === "mobile") {
      const number = value.trim();
      if (number && !/^\+?\d{10,15}$/.test(number)) throw new Error("Enter 10 to 15 digits with an optional + prefix.");
      const result = await request("user/mobile", "POST", { mobile: number || null });
      setProfile({ ...profile, mobile: result.mobile });
    } else if (profile && action === "unlink") {
      await request("user/telegram", "DELETE");
      setProfile({ ...profile, telegram_chat_id: null, notify_telegram: false });
    } else if (action === "link") {
      const data = await request("user/profile");
      if (!data.telegram_chat_id) throw new Error("Connection pending. Start the bot in Telegram and check again.");
      setProfile(data);
    }
  });

  const register = () => run("register", async () => {
    const optionsJSON = await request("passkeys/register/options", "POST", {});
    const response = await startRegistration({ optionsJSON });
    const result = await request("passkeys/register/verify", "POST", { response, label: label.trim() || "This Device" });
    setKeys([{ ...result.passkey, created_at: new Date().toISOString(), last_used_at: null }, ...keys]);
    setSelected(result.passkey.id);
    setLabel("");
  });

  return <div id="account-settings">
    <main>
      <div className="title-row">
        <h1>Account settings</h1>
        <button className="text-btn logout" disabled={!!busy} onClick={() => open("logout")}><LogOut className="icon"/>Log out</button>
      </div>
      <section className="identity" aria-label="Profile">
        <img className="scene" src={scene} alt=""/>
        {photo ? <img className="avatar" src={photo} alt="" referrerPolicy="no-referrer"/> :
          <span className="avatar">{name[0].toUpperCase()}</span>}
        <div className="identity-text">
          <h2 title={name}>{name}</h2>
          <button className="text-btn" disabled={!!busy} onClick={() => open("name")}><Pencil className="icon"/>Edit profile</button>
        </div>
      </section>
      <TaaraVoiceSelect value={taara.voice} onChange={taara.setVoice} />
      {loadError && <p role="alert">{loadError} <button className="inline-link" disabled={!!busy} onClick={() => {setLoadError(""); setRetry(retry+1);}}>Retry</button></p>}
      {!action && error && <p role="alert">{error}</p>}
      {!profile && !loadError && <p className="empty" role="status">Loading settings…</p>}
      {profile && <div className="columns">
        <section className="trade">
          <h2>Trade alerts</h2>
          <p className="sub">Choose where to get notified when an order is executed.</p>
          <div className="list">
            {channels.map(([type, title, icon]) => {
              const missing = type === "notify_whatsapp" && !mobile ? "mobile" : type === "notify_telegram" && !linked ? "link" : null;
              const checked = !missing && !!profile[type];
              return <div className="row" key={type}>
                <img className="channel" src={icon} alt=""/>
                <div className="details"><h3>{title}</h3>
                  {type === "notify_email" && <p>{domain ? local.slice(0, Math.min(5, Math.max(1, local.length-2))) + "••••@" + domain : "No email address"}</p>}
                  {type === "notify_whatsapp" && <p><span>{mobile ? (mobile.startsWith("+91") || mobile.length === 10 ? "+91 " : "") + "••••• •" + mobile.slice(-4) : "No number"}</span>
                    <button className="inline-link" disabled={!!busy} onClick={() => open("mobile")}>{mobile ? "Change" : "Add number"}</button></p>}
                  {type === "notify_telegram" && <p>PaperBull Bot<span className="dot">·</span>
                    <button id="link-state" className="inline-link" disabled={!!busy} onClick={() => open(linked ? "unlink" : "link")}>{linked ? "Linked" : "Link"}</button></p>}
                </div>
                <button role="switch" aria-label={title + " trade alerts"} aria-checked={checked} aria-busy={busy === type} disabled={!!busy}
                  onClick={() => missing ? open(missing) : run(type, async () => {
                    await request("user/notifications", "POST", { type, value: !checked });
                    setProfile({ ...profile, [type]: !checked });
                  })}/>
              </div>;
            })}
            {pushSupported && <div className="row">
              <span className="channel" style={{ display: "inline-flex", alignItems: "center", justifyContent: "center" }}><Bell className="icon" /></span>
              <div className="details">
                <h3>Device push</h3>
                <p>
                  <span>Windows &amp; mobile bar</span>
                  {pushEnabled && <>
                    <span className="dot">·</span>
                    <button className="inline-link" disabled={!!busy} onClick={() => run("push-test", async () => {
                      setPushNote("");
                      await sendTestDevicePush();
                      setPushNote("Test notification sent.");
                    })}>Send test</button>
                  </>}
                </p>
                {pushNote && <p style={{ fontSize: 12, opacity: 0.8 }}>{pushNote}</p>}
              </div>
              <button
                role="switch"
                aria-label="Device push notifications"
                aria-checked={pushEnabled}
                aria-busy={busy === "push"}
                disabled={!!busy}
                onClick={() => run("push", async () => {
                  setPushNote("");
                  if (pushEnabled) {
                    await unsubscribeFromDevicePush();
                    setPushEnabled(false);
                  } else {
                    await subscribeToDevicePush();
                    setPushEnabled(true);
                  }
                })}
              />
            </div>}
          </div>
        </section>
        <section className="security">
          <h2>Passkeys</h2>
          <p className="sub">Sign in with your fingerprint, Face ID or Windows Hello.</p>
          <div className="list">
            {key ? <div className="row">
              <img className="laptop" src={laptop} alt=""/>
              <div className="details">
                {keys.length === 1 ? <h3>{key.label}</h3> : <div className="device-choice">
                  <select aria-label="Select passkey" value={key.id} disabled={!!busy} onChange={e => setSelected(e.target.value)}>
                    {keys.map(k => <option key={k.id} value={k.id}>{k.label}</option>)}
                  </select><ChevronDown className="icon"/>
                </div>}
                <p>{key.last_used_at ? "Last used " : "Added "}{new Date(key.last_used_at || key.created_at).toLocaleDateString("en-IN", {day:"numeric", month:"short", year:"numeric"})}</p>
              </div>
              <button className="icon-btn remove" aria-label={"Remove " + key.label} disabled={!!busy} onClick={() => open("remove")}><Trash2 className="icon"/></button>
            </div> : <p className="empty">{loadError || "No passkeys yet"}</p>}
          </div>
          {supported ? <form id="add-passkey" onSubmit={e => {e.preventDefault(); register();}}>
            <label htmlFor="device-name">Device name</label>
            <div className="add-line">
              <input id="device-name" maxLength={38} autoComplete="off" placeholder="e.g. My laptop" value={label} disabled={!!busy} onChange={e => setLabel(e.target.value)}/>
              <button className="primary" disabled={!!busy}><Fingerprint className="icon"/>{busy === "register" ? "Adding…" : "Add passkey"}</button>
            </div>
          </form> : <p className="empty">Passkeys require a supported browser and a secure connection.</p>}
        </section>
      </div>}
    </main>
    <dialog ref={modal} aria-labelledby="dialog-title" onCancel={e => {if (busy) e.preventDefault(); else setAction(undefined);}}>
      {action && <form onSubmit={e => {e.preventDefault(); confirm();}}>
        <div className="dialog-title"><h2 id="dialog-title">{dialogs[action][0]}</h2>
          <button type="button" className="icon-btn" aria-label="Close" disabled={!!busy} onClick={() => setAction(undefined)}><X className="icon"/></button>
        </div>
        {action === "logout" && <p>Log out of PaperBull on this device?</p>}
        {action === "remove" && <p>You will no longer be able to sign in with {key.label}.</p>}
        {action === "unlink" && <p>This disconnects PaperBull Bot and turns off Telegram alerts.</p>}
        {action === "link" && <p>Open <a href={`https://t.me/${bot}?start=${encodeURIComponent(user.uid)}`} target="_blank" rel="noreferrer">PaperBull Bot</a>, tap Start, then return here to check the connection.</p>}
        {action === "mobile" && <p>Include your country code, for example +919876543210. Leave blank to remove your number.</p>}
        {(action === "name" || action === "mobile") && <>
          <label htmlFor="edit-value">{action === "name" ? "Display name" : "Mobile number"}</label>
          <input id="edit-value" autoFocus type={action === "name" ? "text" : "tel"} required={action === "name"} maxLength={action === "name" ? 36 : 16} disabled={!!busy} value={value} onChange={e => setValue(e.target.value)}/>
        </>}
        {error && <p role="alert">{error}</p>}
        <div className="actions">
          <button type="button" className="secondary" disabled={!!busy} onClick={() => setAction(undefined)}>Cancel</button>
          <button className={["remove","unlink","logout"].includes(action) ? "primary danger" : "primary"} disabled={!!busy}>{busy ? "Working…" : dialogs[action][1]}</button>
        </div>
      </form>}
    </dialog>
  </div>;
}
