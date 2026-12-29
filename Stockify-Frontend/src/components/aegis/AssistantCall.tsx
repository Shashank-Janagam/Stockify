import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { formatDomContextSummary, runDomAction, waitForScreenReady } from "./assistantDom";
import { chooseCaptionPlacement, getAttentionPoint, type AttentionPoint, type CaptionPlacement } from "./captionPlacement";
import "./AssistantCall.css";

type CallState = "connecting" | "reconnecting" | "listening" | "working" | "speaking" | "replying" | "stopping" | "error";

const MUTED_KEY = "paperbull.assistant.muted";
const POS_KEY = "paperbull.assistant.pos";
const CAPTION_FEATHER_CHARS = 8;

const IDLE_PROMPTS = [
  "Listening. Ask anything or say a page to open.",
  "Ready when you are.",
  "Say a stock, portfolio question, or command.",
  "Go ahead — I’m listening.",
];

function getVoiceWsUrl(threadId?: string | null): string {
  const host = (import.meta.env.VITE_HOST_ADDRESS || "").replace(/\/$/, "");
  const explicit = (import.meta.env.VITE_AEGIS_WS_URL || "").replace(/\/$/, "");
  let base: string;
  if (explicit) {
    base = `${explicit}/voice/live`;
  } else if (host && !/localhost|127\.0\.0\.1/i.test(host)) {
    base = `${host.replace(/^http/, "ws")}/aegis/voice/live`;
  } else {
    const proto = window.location.protocol === "https:" ? "wss" : "ws";
    base = `${proto}://${window.location.hostname}:5050/voice/live`;
  }
  const params = new URLSearchParams();
  if (threadId) params.set("thread_id", threadId);
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}

function loadMuted(): boolean {
  try {
    const saved = localStorage.getItem(MUTED_KEY);
    // Match Jarvis: spoken replies start muted until the user enables the speaker.
    return saved === null ? true : saved === "true";
  } catch {
    return true;
  }
}

function loadPos(): { x: number; y: number } | null {
  try {
    const raw = localStorage.getItem(POS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (Number.isFinite(parsed?.x) && Number.isFinite(parsed?.y)) return parsed;
  } catch { /* ignore */ }
  return null;
}

function downsampleToInt16(input: Float32Array, inputRate: number, targetRate = 16000): ArrayBuffer {
  if (inputRate === targetRate) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const s = Math.max(-1, Math.min(1, input[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out.buffer;
  }
  const ratio = inputRate / targetRate;
  const newLen = Math.max(1, Math.floor(input.length / ratio));
  const out = new Int16Array(newLen);
  for (let i = 0; i < newLen; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    let count = 0;
    for (let j = start; j < end; j++) {
      sum += input[j];
      count++;
    }
    const s = Math.max(-1, Math.min(1, count > 0 ? sum / count : 0));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out.buffer;
}

function readPageContext(pathname: string): { route: string; symbol: string; summary: string } {
  const stockMatch = pathname.match(/^\/stocks\/([^/]+)/);
  const symbol = stockMatch ? decodeURIComponent(stockMatch[1]) : "";
  return { route: pathname, symbol, summary: formatDomContextSummary(80) };
}

function MicGlyph({ muted }: { muted: boolean }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="9" y="3.5" width="6" height="10.5" rx="3" fill="currentColor" />
      <path d="M6.2 10.8a5.8 5.8 0 0 0 11.6 0" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
      <path d="M12 16.6v3.2M8.8 19.8h6.4" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
      {muted && (
        <>
          <path d="M4.5 4.5l15 15" stroke="#ececef" strokeWidth="3.6" strokeLinecap="round" />
          <path d="M4.5 4.5l15 15" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
        </>
      )}
    </svg>
  );
}

function SpeakerGlyph({ muted }: { muted: boolean }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M4.5 9.5h3.8L12.5 5.8v12.4l-4.2-3.7H4.5z" fill="currentColor" />
      {!muted ? (
        <>
          <path d="M15.4 9.1a4.2 4.2 0 0 1 0 5.8" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
          <path d="M17.9 6.6a7.6 7.6 0 0 1 0 10.8" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
        </>
      ) : (
        <>
          <path d="M15.2 9.4l5.2 5.2M20.4 9.4l-5.2 5.2" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
        </>
      )}
    </svg>
  );
}

function describeDomAction(action: string, args: Record<string, unknown>): string {
  const rawTarget = String(args.target ?? "").trim();
  let label = rawTarget;
  const numMatch = rawTarget.match(/^#?(\d+)$/);
  if (numMatch) {
    const el = document.querySelector(`[data-pb-dom-id="${numMatch[1]}"]`) as HTMLElement | null;
    if (el) {
      label = (
        el.getAttribute("aria-label") ||
        el.getAttribute("placeholder") ||
        el.getAttribute("title") ||
        el.innerText ||
        ""
      )
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 26);
    } else {
      label = "";
    }
  } else {
    label = label.slice(0, 26);
  }
  switch (action) {
    case "dom_snapshot":
      return "Reading page…";
    case "dom_click":
      return label ? `Clicking ${label}…` : "Clicking control…";
    case "dom_type":
      return label ? `Typing in ${label}…` : "Typing…";
    case "dom_select": {
      const opt = String(args.option_text ?? "").trim().slice(0, 24);
      return opt ? `Selecting ${opt}…` : "Selecting option…";
    }
    case "dom_scroll":
      return `Scrolling ${String(args.direction ?? "down").trim().toLowerCase()}…`;
    default:
      return "Working…";
  }
}

interface AssistantCallProps {
  threadId?: string | null;
  onClose: () => void;
}

export default function AssistantCall({ threadId, onClose }: AssistantCallProps) {
  const location = useLocation();
  const navigate = useNavigate();

  const [state, setState] = useState<CallState>("connecting");
  const [workStatus, setWorkStatus] = useState<string | null>(null);
  const [showWorkCaption, setShowWorkCaption] = useState(false);
  const activeToolRef = useRef(false);
  const workCaptionTimerRef = useRef<number | null>(null);
  const [micMuted, setMicMuted] = useState(false);
  const [speakerMuted, setSpeakerMuted] = useState<boolean>(loadMuted);
  const [networkSlow, setNetworkSlow] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  // Caption state with Jarvis progressive reveal + hold + fade
  const [captionText, setCaptionText] = useState("");
  const [captionDone, setCaptionDone] = useState(true);
  const [captionVisible, setCaptionVisible] = useState(false);
  const [revealCount, setRevealCount] = useState(0);
  const captionHideTimerRef = useRef<number | null>(null);
  const revealRafRef = useRef<number | null>(null);
  const captionTextRef = useRef("");
  const captionDoneRef = useRef(true);
  const revealCountRef = useRef(0);
  const captionWrapRef = useRef<HTMLDivElement>(null);
  const [captionPlacement, setCaptionPlacement] = useState<CaptionPlacement | null>(null);
  const captionPlacementRef = useRef<CaptionPlacement | null>(null);
  const pointerRef = useRef<AttentionPoint | null>(null);
  const lastActionRef = useRef<{ ts: number; path: string; x: number; y: number } | null>(null);
  captionTextRef.current = captionText;
  captionDoneRef.current = captionDone;
  captionPlacementRef.current = captionPlacement;

  // Floating bar position (draggable, clamped, persisted)
  const barRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(loadPos);
  const latestPosRef = useRef<{ x: number; y: number } | null>(pos);
  latestPosRef.current = pos;
  const [barRect, setBarRect] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number; moved: boolean } | null>(null);

  const micMutedRef = useRef(micMuted);
  micMutedRef.current = micMuted;
  const speakerMutedRef = useRef(speakerMuted);
  speakerMutedRef.current = speakerMuted;

  const wsRef = useRef<WebSocket | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const silentGainRef = useRef<GainNode | null>(null);
  const nextPlayTimeRef = useRef(0);
  const activeSourcesRef = useRef<AudioBufferSourceNode[]>([]);
  const lastRttRef = useRef<number | null>(null);
  const pingSentAtRef = useRef<number | null>(null);
  const lastSlowStateRef = useRef({ slow: false, lastStall: 0, slowSince: 0 });
  const mountedRef = useRef(true);
  const lastContextRef = useRef("");
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const pushPageContext = (force = false) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const ctx = readPageContext(window.location.pathname);
    const sig = `${ctx.route}|${ctx.summary}`;
    if (!force && sig === lastContextRef.current) return;
    lastContextRef.current = sig;
    ws.send(JSON.stringify({ type: "context", ...ctx }));
  };

  const clampPos = (x: number, y: number, w: number, h: number) => {
    const pad = 8;
    return {
      x: Math.min(Math.max(pad, Math.round(x)), Math.max(pad, window.innerWidth - w - pad)),
      y: Math.min(Math.max(pad, Math.round(y)), Math.max(pad, window.innerHeight - h - pad)),
    };
  };

  const syncBarRect = () => {
    const el = barRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setBarRect({ left: r.left, top: r.top, width: r.width, height: r.height });
  };

  useEffect(() => {
    syncBarRect();
    const onResize = () => {
      const el = barRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      setPos((prev) => (prev ? clampPos(prev.x, prev.y, r.width, r.height) : prev));
      syncBarRect();
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [state, pos]);

  const stopPlayback = () => {
    activeSourcesRef.current.forEach((src) => {
      src.onended = null;
      try { src.stop(); } catch { /* ignore */ }
    });
    activeSourcesRef.current = [];
    if (audioCtxRef.current) {
      nextPlayTimeRef.current = audioCtxRef.current.currentTime;
    }
  };

  const scheduleHideCaption = (text: string, afterReveal = false) => {
    if (captionHideTimerRef.current) {
      window.clearTimeout(captionHideTimerRef.current);
      captionHideTimerRef.current = null;
    }
    const holdMs = afterReveal
      ? 4500
      : Math.max(5000, Math.min(10000, 2800 + 55 * text.length));
    captionHideTimerRef.current = window.setTimeout(() => {
      captionHideTimerRef.current = null;
      setCaptionVisible(false);
    }, holdMs);
  };

  // Track where the user's pointer/eye is looking (passive, zero overhead).
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      if (e.target instanceof Element && e.target.closest(".acall-bar")) return;
      pointerRef.current = { x: e.clientX, y: e.clientY };
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => window.removeEventListener("pointermove", onMove);
  }, []);

  // Re-clamp rendered caption inside viewport if wrapped text grows taller than predicted.
  useEffect(() => {
    const el = captionWrapRef.current;
    if (!el || !captionVisible) return;
    const obs = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      setCaptionPlacement((prev) => {
        if (!prev) return prev;
        const maxX = Math.max(8, window.innerWidth - r.width - 8);
        const maxY = Math.max(8, window.innerHeight - r.height - 8);
        const nextLeft = Math.max(8, Math.min(maxX, prev.left));
        const nextTop = Math.max(8, Math.min(maxY, prev.top));
        if (nextLeft === prev.left && nextTop === prev.top) return prev;
        return { ...prev, left: Math.round(nextLeft), top: Math.round(nextTop) };
      });
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, [captionVisible, captionText]);

  const placeCaptionForTurn = (textLen: number, prevPlacement: CaptionPlacement | null) => {
    const el = barRef.current;
    const br = el?.getBoundingClientRect();
    const barBox = br
      ? { left: br.left, top: br.top, right: br.right, bottom: br.bottom }
      : null;
    const attention = getAttentionPoint(
      lastActionRef.current,
      pointerRef.current,
      window.location.pathname,
      window.innerWidth,
      window.innerHeight
    );
    const chosen = chooseCaptionPlacement(Math.max(textLen, 42), attention, barBox, prevPlacement);
    captionPlacementRef.current = chosen;
    setCaptionPlacement(chosen);
  };

  const pushCaption = (rawText: string, done: boolean) => {
    const clean = rawText.replace(/\s+/g, " ").trim();
    if (!clean) {
      setCaptionDone(true);
      setCaptionVisible(false);
      return;
    }
    const prev = captionTextRef.current;
    const isSame = prev && prev.toLowerCase() === clean.toLowerCase() && !captionDoneRef.current;
    if (isSame) {
      setCaptionDone(done);
      if (done) scheduleHideCaption(clean);
      return;
    }
    const isContinuation = prev && !captionDoneRef.current && clean.startsWith(prev.slice(0, Math.min(prev.length, 12)));
    if (!isContinuation || !captionPlacementRef.current) {
      revealCountRef.current = 0;
      setRevealCount(0);
      // Compute plain-space placement once per reply turn so words stay anchored while streaming.
      placeCaptionForTurn(clean.length, null);
    }
    setCaptionText(clean);
    setCaptionDone(done);
    setCaptionVisible(true);
    if (done) {
      scheduleHideCaption(clean);
    } else if (captionHideTimerRef.current) {
      window.clearTimeout(captionHideTimerRef.current);
      captionHideTimerRef.current = null;
    }
  };

  // Smooth progressive character reveal matching Jarvis caption speed
  useEffect(() => {
    if (!captionVisible || !captionText) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      revealCountRef.current = captionText.length + CAPTION_FEATHER_CHARS;
      setRevealCount(revealCountRef.current);
      return;
    }
    let lastTs = performance.now();
    const step = (now: number) => {
      const target = captionTextRef.current.length + CAPTION_FEATHER_CHARS;
      const dt = Math.min(0.05, Math.max(0.004, (now - lastTs) / 1000));
      lastTs = now;
      if (revealCountRef.current < target) {
        const speed = Math.max(42, captionTextRef.current.length / 1.35);
        revealCountRef.current = Math.min(target, revealCountRef.current + speed * dt);
        setRevealCount(revealCountRef.current);
        if (revealCountRef.current >= target && captionDoneRef.current) {
          scheduleHideCaption(captionTextRef.current, true);
        }
        revealRafRef.current = requestAnimationFrame(step);
      } else {
        revealRafRef.current = null;
      }
    };
    if (revealCountRef.current < captionText.length + CAPTION_FEATHER_CHARS) {
      revealRafRef.current = requestAnimationFrame(step);
    }
    return () => {
      if (revealRafRef.current) {
        cancelAnimationFrame(revealRafRef.current);
        revealRafRef.current = null;
      }
    };
  }, [captionText, captionVisible]);

  // Report RTT slowness with Jarvis hysteresis
  const reportRtt = (rttMs: number) => {
    const now = performance.now();
    const st = lastSlowStateRef.current;
    if (rttMs >= 900) {
      if (!st.slow) st.slowSince = now;
      st.slow = true;
      st.lastStall = now;
      setNetworkSlow(true);
    } else if (rttMs < 450 && st.slow && now - st.lastStall >= 5000 && now - st.slowSince >= 3000) {
      st.slow = false;
      setNetworkSlow(false);
    }
  };

  // Keep page context + interactive DOM synced on route changes and in-page updates (tabs/modals).
  useEffect(() => {
    const timer = window.setTimeout(() => pushPageContext(), 220);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.pathname]);

  useEffect(() => {
    let timer: number | null = null;
    const observer = new MutationObserver((mutations) => {
      const relevant = mutations.some((m) => {
        const target = m.target instanceof Element ? m.target : m.target.parentElement;
        return !target || !target.closest(".acall-bar, .acall-caption-wrap, .acall-slow");
      });
      if (!relevant) return;
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        pushPageContext();
      }, 650);
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      if (timer) window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sync mic mute state to backend
  useEffect(() => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "mic_muted", muted: micMuted }));
    }
  }, [micMuted]);

  const toggleSpeaker = () => {
    setSpeakerMuted((prev) => {
      const next = !prev;
      try { localStorage.setItem(MUTED_KEY, String(next)); } catch { /* ignore */ }
      if (next) {
        stopPlayback();
        setState((cur) => (cur === "speaking" ? "listening" : cur));
      }
      return next;
    });
  };

  const endSession = () => {
    setState("stopping");
    try {
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: "stop" }));
      }
    } catch { /* ignore */ }
    onCloseRef.current();
  };

  const clearWorkStatus = (keepVisibleForReply = false) => {
    activeToolRef.current = false;
    if (workCaptionTimerRef.current) {
      window.clearTimeout(workCaptionTimerRef.current);
      workCaptionTimerRef.current = null;
    }
    setWorkStatus(null);
    setShowWorkCaption(false);
    if (!keepVisibleForReply) {
      setCaptionVisible((vis) => (captionTextRef.current ? vis : false));
    }
  };

  const beginWorkStatus = (status: string, immediateCaption: boolean) => {
    activeToolRef.current = true;
    setWorkStatus(status);
    setState("working");
    if (workCaptionTimerRef.current) {
      window.clearTimeout(workCaptionTimerRef.current);
      workCaptionTimerRef.current = null;
    }
    if (immediateCaption) {
      if (!captionPlacementRef.current) placeCaptionForTurn(status.length, null);
      setShowWorkCaption(true);
    } else {
      workCaptionTimerRef.current = window.setTimeout(() => {
        workCaptionTimerRef.current = null;
        if (activeToolRef.current) {
          if (!captionPlacementRef.current) placeCaptionForTurn(status.length, null);
          setShowWorkCaption(true);
        }
      }, 220);
    }
  };

  const enqueuePcm24k = (arrayBuffer: ArrayBuffer) => {
    if (speakerMutedRef.current) return;
    const ctx = audioCtxRef.current;
    if (!ctx) return;
    if (ctx.state === "suspended") {
      ctx.resume().catch(() => {});
    }
    const int16 = new Int16Array(arrayBuffer);
    if (!int16.length) return;
    const audioBuf = ctx.createBuffer(1, int16.length, 24000);
    const channel = audioBuf.getChannelData(0);
    for (let i = 0; i < int16.length; i++) {
      channel[i] = int16[i] / 0x8000;
    }
    const src = ctx.createBufferSource();
    src.buffer = audioBuf;
    src.connect(ctx.destination);
    const startAt = Math.max(ctx.currentTime + 0.02, nextPlayTimeRef.current);
    src.start(startAt);
    nextPlayTimeRef.current = startAt + audioBuf.duration;
    activeSourcesRef.current.push(src);
    src.onended = () => {
      activeSourcesRef.current = activeSourcesRef.current.filter((s) => s !== src);
      if (activeSourcesRef.current.length === 0) {
        setState((cur) => (cur === "speaking" ? (activeToolRef.current ? "working" : "listening") : cur));
      }
    };
    // Keep working status visible in the pill while a tool is still running.
    if (!activeToolRef.current) setState("speaking");
  };

  useEffect(() => {
    mountedRef.current = true;
    let cancelled = false;
    let pingTimer: number | null = null;
    let connectTimeout: number | null = null;
    let greetedOnce = false;
    setState("connecting");
    setErrorMsg(null);
    setNetworkSlow(false);
    setCaptionText("");
    setCaptionVisible(false);

    const release = () => {
      if (cancelled) return;
      cancelled = true;
      if (connectTimeout) window.clearTimeout(connectTimeout);
      if (pingTimer) window.clearInterval(pingTimer);
      if (workCaptionTimerRef.current) window.clearTimeout(workCaptionTimerRef.current);
      if (captionHideTimerRef.current) window.clearTimeout(captionHideTimerRef.current);
      if (revealRafRef.current) cancelAnimationFrame(revealRafRef.current);
      stopPlayback();
      processorRef.current?.disconnect();
      processorRef.current = null;
      silentGainRef.current?.disconnect();
      silentGainRef.current = null;
      void audioCtxRef.current?.close();
      audioCtxRef.current = null;
      micStreamRef.current?.getTracks().forEach((t) => t.stop());
      micStreamRef.current = null;
      wsRef.current?.close();
      wsRef.current = null;
    };

    const fail = (message: string) => {
      if (cancelled) return;
      release();
      setErrorMsg(message);
      setState("error");
    };

    const start = async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          fail("Microphone needs HTTPS or localhost.");
          return;
        }
        const ctx = new AudioContext();
        audioCtxRef.current = ctx;
        void ctx.resume().catch(() => {});

        await Promise.resolve();
        if (cancelled) return;

        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        micStreamRef.current = stream;
        nextPlayTimeRef.current = ctx.currentTime;

        const ws = new WebSocket(getVoiceWsUrl(threadId));
        ws.binaryType = "arraybuffer";
        wsRef.current = ws;
        connectTimeout = window.setTimeout(() => fail("Connection timed out."), 30000);

        ws.onmessage = (event) => {
          if (cancelled) return;
          if (event.data instanceof ArrayBuffer) {
            enqueuePcm24k(event.data);
            return;
          }
          try {
            const msg = JSON.parse(event.data);
            if (msg.type === "pong" && typeof msg.ts === "number") {
              const rtt = Math.max(0, performance.now() - msg.ts);
              lastRttRef.current = rtt;
              reportRtt(rtt);
              pingSentAtRef.current = null;
              return;
            }
            if (msg.type === "network_status") {
              setNetworkSlow(Boolean(msg.slow));
              return;
            }
            if (msg.type === "state") {
              if (msg.state === "reconnecting") {
                stopPlayback();
                clearWorkStatus();
                setState("reconnecting");
              }
              return;
            }
            if (msg.type === "ready") {
              if (connectTimeout) {
                window.clearTimeout(connectTimeout);
                connectTimeout = null;
              }
              clearWorkStatus();
              setState("listening");
              ws.send(JSON.stringify({ type: "mic_muted", muted: micMutedRef.current }));
              pushPageContext(true);

              if (!processorRef.current) {
                const source = ctx.createMediaStreamSource(stream);
                const processor = ctx.createScriptProcessor(2048, 1, 1);
                const silentGain = ctx.createGain();
                silentGain.gain.value = 0;
                processorRef.current = processor;
                silentGainRef.current = silentGain;
                processor.onaudioprocess = (ev) => {
                  if (cancelled || micMutedRef.current || ws.readyState !== WebSocket.OPEN) return;
                  const pcm = downsampleToInt16(ev.inputBuffer.getChannelData(0), ctx.sampleRate, 16000);
                  ws.send(pcm);
                };
                source.connect(processor);
                processor.connect(silentGain);
                silentGain.connect(ctx.destination);
              }

              if (!pingTimer) {
                pingTimer = window.setInterval(() => {
                  if (ws.readyState !== WebSocket.OPEN) return;
                  const ts = performance.now();
                  pingSentAtRef.current = ts;
                  ws.send(JSON.stringify({ type: "ping", ts, rtt_ms: lastRttRef.current }));
                }, 6000);
              }

              if (!greetedOnce && !msg.resumed) {
                greetedOnce = true;
                const hint = IDLE_PROMPTS[Math.floor(Math.random() * IDLE_PROMPTS.length)];
                pushCaption(hint, true);
              }
            } else if (msg.type === "reply" && typeof msg.text === "string") {
              setShowWorkCaption(false);
              pushCaption(msg.text, Boolean(msg.done));
              if (!activeToolRef.current) {
                if (!msg.done) {
                  setState((cur) => (speakerMutedRef.current ? "replying" : cur === "speaking" ? cur : "speaking"));
                } else if (speakerMutedRef.current || activeSourcesRef.current.length === 0) {
                  setState((cur) => (cur === "replying" || cur === "speaking" ? "listening" : cur));
                }
              }
            } else if (msg.type === "dom_action" && typeof msg.req_id === "string" && typeof msg.action === "string") {
              const domArgs = (msg.args && typeof msg.args === "object") ? msg.args : {};
              beginWorkStatus(describeDomAction(msg.action, domArgs), false);
              void runDomAction(msg.action, domArgs)
                .then((result) => {
                  const pt = result.point as { x?: number; y?: number } | undefined;
                  if (pt && typeof pt.x === "number" && typeof pt.y === "number") {
                    lastActionRef.current = {
                      ts: performance.now(),
                      path: window.location.pathname,
                      x: pt.x,
                      y: pt.y,
                    };
                  }
                  if (!cancelled && ws.readyState === WebSocket.OPEN) {
                    ws.send(JSON.stringify({ type: "dom_result", req_id: msg.req_id, result }));
                  }
                })
                .catch((err) => {
                  if (!cancelled && ws.readyState === WebSocket.OPEN) {
                    ws.send(JSON.stringify({
                      type: "dom_result",
                      req_id: msg.req_id,
                      result: { ok: false, error: err instanceof Error ? err.message : "DOM action failed." },
                    }));
                  }
                });
            } else if (msg.type === "tool_start") {
              const nextStatus = typeof msg.status === "string" && msg.status.trim() ? msg.status.trim() : "Working…";
              beginWorkStatus(nextStatus, Boolean(msg.show_caption) || msg.tool === "ask_aegis");
            } else if (msg.type === "tool_end") {
              clearWorkStatus(true);
              setState((cur) =>
                cur === "working"
                  ? activeSourcesRef.current.length > 0 && !speakerMutedRef.current
                    ? "speaking"
                    : "listening"
                  : cur
              );
            } else if (msg.type === "navigate" && typeof msg.path === "string") {
              navigateRef.current(msg.path, msg.tab ? { state: { tab: msg.tab } } : undefined);
              void waitForScreenReady(1500).then(() => pushPageContext(true));
            } else if (msg.type === "interrupted") {
              stopPlayback();
              clearWorkStatus();
              setState("listening");
            } else if (msg.type === "turn_complete") {
              // Do not clear working status if a background tool (e.g. ask_aegis) is still executing.
              if (!activeToolRef.current) {
                clearWorkStatus(true);
                if (speakerMutedRef.current || activeSourcesRef.current.length === 0) {
                  setState((cur) => (cur === "working" ? cur : "listening"));
                }
              }
            } else if (msg.type === "end_call") {
              release();
              onCloseRef.current();
            } else if (msg.type === "error") {
              fail(msg.message || "Voice error.");
            }
          } catch {
            fail("Could not read assistant message.");
          }
        };

        ws.onerror = () => fail("Could not connect.");
        ws.onclose = () => {
          if (!cancelled && mountedRef.current) {
            fail("Call ended.");
          }
        };
      } catch (err) {
        fail(
          err instanceof DOMException && err.name === "NotAllowedError"
            ? "Allow microphone access."
            : "Check your microphone."
        );
      }
    };

    void start();
    return () => {
      mountedRef.current = false;
      release();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt, threadId]);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button")) return;
    const el = barRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: rect.left,
      origY: rect.top,
      moved: false,
    };
    el.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    const el = barRef.current;
    if (!d || !el) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (!d.moved && dx * dx + dy * dy < 25) return;
    d.moved = true;
    el.setAttribute("data-dragging", "true");
    const nextPos = clampPos(d.origX + dx, d.origY + dy, el.offsetWidth, el.offsetHeight);
    latestPosRef.current = nextPos;
    setPos(nextPos);
  };

  const onPointerUp = () => {
    const d = dragRef.current;
    if (!d) return;
    dragRef.current = null;
    barRef.current?.removeAttribute("data-dragging");
    if (d.moved && latestPosRef.current) {
      try { localStorage.setItem(POS_KEY, JSON.stringify(latestPosRef.current)); } catch { /* ignore */ }
    }
  };

  let pillLabel = "Listening";
  if (state === "error") pillLabel = errorMsg || "Unavailable";
  else if (state === "connecting") pillLabel = "Connecting";
  else if (state === "reconnecting") pillLabel = "Reconnecting";
  else if (state === "stopping") pillLabel = "Stopping";
  else if (networkSlow && state === "listening") pillLabel = "Slow connection";
  else if (state === "working") pillLabel = workStatus || "Working…";
  else if (state === "speaking") pillLabel = "Speaking";
  else if (state === "replying") pillLabel = "Replying";
  else if (micMuted) pillLabel = "Mic muted";

  const barStyle = pos
    ? { left: `${pos.x}px`, top: `${pos.y}px`, transform: "none" }
    : undefined;

  const anchorLeft = barRect ? barRect.left + barRect.width / 2 : window.innerWidth / 2;
  const barBottom = barRect ? barRect.top + barRect.height : 48;
  const showingWorkBubble = Boolean(showWorkCaption && workStatus);
  const bubbleVisible = showingWorkBubble || Boolean(captionVisible && captionText);
  const captionStyle: React.CSSProperties = {
    left: `${captionPlacement?.left ?? Math.max(8, Math.round(anchorLeft - 140))}px`,
    top: `${captionPlacement?.top ?? barBottom + 10}px`,
    maxWidth: `${captionPlacement?.maxWidth ?? 390}px`,
    transform: `translateY(${bubbleVisible ? 0 : 4}px)`,
    opacity: bubbleVisible ? 1 : 0,
  };

  const slowStyle: React.CSSProperties = {
    left: `${anchorLeft}px`,
    top: `${barBottom + 8}px`,
    transform: `translateX(-50%) translateY(${networkSlow && !bubbleVisible ? 0 : 4}px)`,
    opacity: networkSlow && !bubbleVisible ? 1 : 0,
  };

  // Build smooth feathered caption reveal
  const fullLen = captionText.length;
  const solidEnd = Math.max(0, Math.min(fullLen, Math.floor(revealCount - CAPTION_FEATHER_CHARS)));
  const fadeEnd = Math.max(solidEnd, Math.min(fullLen, Math.ceil(revealCount)));
  const solidPart = captionText.slice(0, solidEnd);
  const fadingChars = captionText.slice(solidEnd, fadeEnd);
  const hiddenPart = captionText.slice(fadeEnd);

  return (
    <>
      <div
        ref={barRef}
        className="acall-bar"
        style={barStyle}
        role="region"
        aria-label="Assistant call controls"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <button
          type="button"
          className="acall-circle"
          aria-label={micMuted ? "Unmute microphone" : "Mute microphone"}
          title={micMuted ? "Unmute mic" : "Mute mic"}
          aria-pressed={micMuted}
          onClick={() => setMicMuted((v) => !v)}
        >
          <span className="acall-circle-inner">
            <MicGlyph muted={micMuted} />
          </span>
        </button>

        <div className="acall-pill" data-working={state === "working" ? "true" : undefined}>
          <span className="acall-label" role="status" title={pillLabel}>{pillLabel}</span>
          {state === "error" && (
            <button type="button" className="acall-retry" onClick={() => setAttempt((n) => n + 1)}>
              Retry
            </button>
          )}
          <button
            type="button"
            className="acall-stop"
            onClick={endSession}
            aria-label="Stop call"
            title="Stop"
          >
            <span className="acall-stop-square" aria-hidden="true" />
          </button>
        </div>

        <button
          type="button"
          className="acall-circle"
          aria-label={speakerMuted ? "Unmute speaker" : "Mute speaker"}
          title={speakerMuted ? "Unmute speaker" : "Mute speaker"}
          aria-pressed={speakerMuted}
          onClick={toggleSpeaker}
        >
          <span className="acall-circle-inner">
            <SpeakerGlyph muted={speakerMuted} />
          </span>
        </button>
      </div>

      {(showingWorkBubble || captionText) && (
        <div ref={captionWrapRef} className="acall-caption-wrap" style={captionStyle} aria-live="polite">
          <div className="acall-caption-card" style={{ maxWidth: `${Math.max(120, (captionPlacement?.maxWidth ?? 390) - 26)}px` }}>
            {showingWorkBubble ? (
              <span className="acall-work-status">{workStatus}</span>
            ) : (
              <>
                {solidPart}
                {fadingChars.split("").map((ch, idx) => {
                  const alpha = Math.max(0, Math.min(1, revealCount - (solidEnd + idx) - 0.5) / CAPTION_FEATHER_CHARS + 0.35);
                  return (
                    <span key={`${solidEnd + idx}`} style={{ opacity: Math.min(1, alpha) }}>
                      {ch}
                    </span>
                  );
                })}
                {hiddenPart && <span style={{ opacity: 0 }}>{hiddenPart}</span>}
              </>
            )}
          </div>
          <span className="acall-caption-dot" aria-hidden="true" />
        </div>
      )}

      {networkSlow && !bubbleVisible && (
        <div className="acall-slow" style={slowStyle} role="status">
          <span className="acall-slow-dot" aria-hidden="true" />
          <span>Slow connection</span>
        </div>
      )}
    </>
  );
}
