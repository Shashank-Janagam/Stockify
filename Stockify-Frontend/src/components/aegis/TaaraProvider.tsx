import { createContext, useContext, useState, type ReactNode } from "react";
import AegisVoiceModal from "./AegisVoiceModal";
import {
  loadVoice,
  loadVoiceInstructions,
  loadVoicePersona,
  type VoicePersonaId,
} from "./TaaraVoice";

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

  function setVoice(next: string) {
    updateVoice(next);
    try { localStorage.setItem(storageKey, next); } catch { /* Session only */ }
  }

  function setPersona(next: VoicePersonaId) {
    updatePersona(next);
    try { localStorage.setItem(personaKey, next); } catch { /* Session only */ }
  }

  function setVoiceInstructions(next: string) {
    const trimmed = next.slice(0, 600);
    updateVoiceInstructions(trimmed);
    try { localStorage.setItem(instructionsKey, trimmed); } catch { /* Session only */ }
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
