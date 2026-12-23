import "./Taara.css";

export const DEFAULT_VOICE = "Aoede";
export const DEFAULT_VOICE_PERSONA = "balanced";
export const VOICE_PERSONAS = [
  { id: "balanced", title: "Balanced", desc: "Warm, clear, 1-3 sentences" },
  { id: "mentor", title: "Trading Mentor", desc: "Simple step-by-step explanations" },
  { id: "pro", title: "Pro Desk", desc: "Ultra-brief numbers & levels" },
  { id: "risk", title: "Risk Coach", desc: "Highlights downside & stop-loss" },
] as const;
export type VoicePersonaId = (typeof VOICE_PERSONAS)[number]["id"];

const VOICE_OPTIONS = [
  { id: "Aoede", label: "Aoede · Warm" },
  { id: "Kore", label: "Kore · Firm" },
  { id: "Leda", label: "Leda · Soft" },
  { id: "Zephyr", label: "Zephyr · Bright" },
  { id: "Puck", label: "Puck · Upbeat" },
  { id: "Charon", label: "Charon · Calm" },
  { id: "Fenrir", label: "Fenrir · Deep" },
  { id: "Orus", label: "Orus · Steady" },
] as const;

export function loadVoice(key: string) {
  try {
    const saved = localStorage.getItem(key) ?? localStorage.getItem("aegis_voice_name");
    return VOICE_OPTIONS.find(v => v.id === saved)?.id ?? DEFAULT_VOICE;
  } catch {
    return DEFAULT_VOICE;
  }
}

export function loadVoicePersona(key: string): VoicePersonaId {
  try {
    const saved = localStorage.getItem(key);
    return VOICE_PERSONAS.find(p => p.id === saved)?.id ?? DEFAULT_VOICE_PERSONA;
  } catch {
    return DEFAULT_VOICE_PERSONA;
  }
}

export function loadVoiceInstructions(key: string): string {
  try {
    return (localStorage.getItem(key) ?? "").slice(0, 600);
  } catch {
    return "";
  }
}

export function TaaraIcon() {
  return <span className="taara-icon" aria-hidden="true" />;
}

export function TaaraVoiceSelect({value, onChange}: {value: string; onChange: (voice: string) => void}) {
  return (
    <label className="taara-choice">
      <span><TaaraIcon />Taara voice</span>
      <select value={value} onChange={event => onChange(event.target.value)}>
        {VOICE_OPTIONS.map(v => <option key={v.id} value={v.id}>{v.label}</option>)}
      </select>
    </label>
  );
}
