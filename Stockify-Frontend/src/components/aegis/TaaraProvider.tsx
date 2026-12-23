import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import AegisVoiceModal from "./AegisVoiceModal";
import {
  DEFAULT_VOICE,
  DEFAULT_VOICE_PERSONA,
  loadVoice,
  loadVoiceInstructions,
  loadVoicePersona,
  VOICE_PERSONAS,
  type VoicePersonaId,
} from "./TaaraVoice";

const HOST = import.meta.env.VITE_HOST_ADDRESS || "";

interface TaaraContextValue {
  open: (threadId?: string | null) => void;
  voice: string;
  setVoice: (voice: string) => void;
  persona: VoicePersonaId;
  setPersona: (persona: VoicePersonaId) => void;
  voiceInstructions: string;
  setVoiceInstructions: (instructions: string) => void;
}

const TaaraContext = createContext<TaaraContextValue | null>(null);

export function useTaara() {
  const context = useContext(TaaraContext);
  if (!context) throw new Error("TaaraProvider is missing");
  return context;
}

// Keyed by account in App so signing out also ends mic and screen capture.
export function TaaraProvider({uid, children}: {uid?: string; children: ReactNode}) {
  const storageKey = "paperbull.taara.voice." + uid;
  const personaKey = "paperbull.taara.persona." + uid;
  const instructionsKey = "paperbull.taara.instructions." + uid;
  const [voice, updateVoice] = useState<string>(() => loadVoice(storageKey));
  const [persona, updatePersona] = useState<VoicePersonaId>(() => loadVoicePersona(personaKey));
  const [voiceInstructions, updateVoiceInstructions] = useState<string>(() => loadVoiceInstructions(instructionsKey));
  const [session, setSession] = useState<{threadId?: string | null} | null>(null);
  const [mini, setMini] = useState(false);

  const persistRemote = (taaraPatch: Partial<{ voice: string; persona: VoicePersonaId; voiceInstructions: string }>) => {
    if (!uid) return;
    fetch(`${HOST}/api/ai/aegis/preferences`, {
      method: "PUT",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ taara: taaraPatch }),
    }).catch(() => { /* localStorage cache already updated */ });
  };

  useEffect(() => {
    if (!uid) return;
    let cancelled = false;
    fetch(`${HOST}/api/ai/aegis/preferences`, { credentials: "include" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data?.taara) return;
        const t = data.taara;
        const nextVoice = typeof t.voice === "string" && t.voice ? t.voice : DEFAULT_VOICE;
        const nextPersona = VOICE_PERSONAS.some((p) => p.id === t.persona)
          ? (t.persona as VoicePersonaId)
          : DEFAULT_VOICE_PERSONA;
        const nextInst = typeof t.voiceInstructions === "string" ? t.voiceInstructions.slice(0, 600) : "";
        updateVoice(nextVoice);
        updatePersona(nextPersona);
        updateVoiceInstructions(nextInst);
        try {
          localStorage.setItem(storageKey, nextVoice);
          localStorage.setItem(personaKey, nextPersona);
          localStorage.setItem(instructionsKey, nextInst);
        } catch { /* ignore */ }
      })
      .catch(() => { /* keep localStorage cache */ });
    return () => { cancelled = true; };
  }, [uid, storageKey, personaKey, instructionsKey]);

  function setVoice(next: string) {
    updateVoice(next);
    try { localStorage.setItem(storageKey, next); } catch { /* Session only */ }
    persistRemote({ voice: next });
  }

  function setPersona(next: VoicePersonaId) {
    updatePersona(next);
    try { localStorage.setItem(personaKey, next); } catch { /* Session only */ }
    persistRemote({ persona: next });
  }

  function setVoiceInstructions(next: string) {
    const trimmed = next.slice(0, 600);
    updateVoiceInstructions(trimmed);
    try { localStorage.setItem(instructionsKey, trimmed); } catch { /* Session only */ }
    persistRemote({ voiceInstructions: trimmed });
  }

  function open(threadId?: string | null) {
    if (!uid) return;
    setSession(current => current ?? {threadId});
    setMini(false);
  }

  return (
    <TaaraContext.Provider value={{voice, setVoice, persona, setPersona, voiceInstructions, setVoiceInstructions, open}}>
      {children}
      {uid && session && (
        <AegisVoiceModal
          threadId={session.threadId}
          voice={voice}
          setVoice={setVoice}
          persona={persona}
          voiceInstructions={voiceInstructions}
          mini={mini}
          setMini={setMini}
          onClose={() => setSession(null)}
        />
      )}
    </TaaraContext.Provider>
  );
}
