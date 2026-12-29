import { createContext, useContext, useState, type ReactNode } from "react";
import AssistantCall from "./AssistantCall";

interface AssistantCallContextValue {
  active: boolean;
  open: (threadId?: string | null) => void;
  close: () => void;
}

const AssistantCallContext = createContext<AssistantCallContextValue | null>(null);

export function useAssistantCall() {
  const ctx = useContext(AssistantCallContext);
  if (!ctx) throw new Error("AssistantCallProvider is missing");
  return ctx;
}

// Keyed by account in App so signing out also ends microphone capture.
export function AssistantCallProvider({ uid, children }: { uid?: string; children: ReactNode }) {
  const [session, setSession] = useState<{ threadId?: string | null } | null>(null);

  const open = (threadId?: string | null) => {
    if (!uid) return;
    setSession((current) => current ?? { threadId });
  };

  const close = () => setSession(null);

  return (
    <AssistantCallContext.Provider value={{ active: Boolean(uid && session), open, close }}>
      {children}
      {uid && session && <AssistantCall threadId={session.threadId} onClose={close} />}
    </AssistantCallContext.Provider>
  );
}
