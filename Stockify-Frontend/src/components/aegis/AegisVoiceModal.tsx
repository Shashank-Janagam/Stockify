import { useEffect, useRef, useState } from "react";
import { Mic, MicOff, Monitor, MonitorOff, Minimize2, Maximize2, PhoneOff } from "lucide-react";

import { TaaraIcon, TaaraVoiceSelect } from "./TaaraVoice";

type VoiceState = "connecting" | "listening" | "thinking" | "speaking" | "error";

interface AegisVoiceModalProps {
  voice: string;
  setVoice: (voice: string) => void;
  persona: string;
  voiceInstructions: string;
  mini: boolean;
  setMini: (value: boolean) => void;
  threadId?: string | null;
  onClose: () => void;
}

function getVoiceWsUrl(
  voice: string,
  persona: string,
  voiceInstructions: string,
  greet: boolean,
  threadId?: string | null,
): string {
  const host = (import.meta.env.VITE_HOST_ADDRESS || "").replace(/\/$/, "");
  const explicit = (import.meta.env.VITE_AEGIS_WS_URL || "").replace(/\/$/, "");
  let base: string;
  if (explicit) {
    base = `${explicit}/voice/live`;
  } else if (host && !/localhost|127\.0\.0\.1/i.test(host)) {
    // Production: Nginx proxies /aegis/ -> Aegis container with WS Upgrade
    base = `${host.replace(/^http/, "ws")}/aegis/voice/live`;
  } else {
    // Local dev: connect directly to Aegis FastAPI server on port 5050
    const proto = window.location.protocol === "https:" ? "wss" : "ws";
    base = `${proto}://${window.location.hostname}:5050/voice/live`;
  }
  const params = new URLSearchParams({voice, persona, greet: greet ? "1" : "0"});
  if (voiceInstructions.trim()) params.set("instructions", voiceInstructions.trim().slice(0, 600));
  if (threadId) params.set("thread_id", threadId);
  return `${base}?${params.toString()}`;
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
    const avg = count > 0 ? sum / count : 0;
    const s = Math.max(-1, Math.min(1, avg));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out.buffer;
}

export default function AegisVoiceModal({ voice, setVoice, persona, voiceInstructions, mini, setMini, threadId, onClose }: AegisVoiceModalProps) {
  const [state, setState] = useState<VoiceState>("connecting");
  const [muted, setMuted] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [attempt, retry] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const thread = useRef(threadId);
  const greeted = useRef(false);
  const analyser = useRef<AnalyserNode | null>(null);
  const captions = useRef<HTMLDivElement>(null);
  const [userText, setUserText] = useState("");
  const [aiText, setAiText] = useState("");
  const [toolQuery, setToolQuery] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [miniPos, setMiniPos] = useState<{ x: number; y: number } | null>(() => {
    try {
      const raw = localStorage.getItem("paperbull.taara.pos");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Number.isFinite(parsed?.x) && Number.isFinite(parsed?.y)) return parsed;
      }
    } catch { /* ignore */ }
    return null;
  });
  const [miniWidth, setMiniWidth] = useState<number>(() => {
    try {
      const w = Number(localStorage.getItem("paperbull.taara.width"));
      if (Number.isFinite(w) && w >= 210 && w <= 560) return w;
    } catch { /* ignore */ }
    return 290;
  });
  const dragRef = useRef<{
    mode: "move" | "resize";
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    origW: number;
  } | null>(null);

  const clampMini = (x: number, y: number, w: number, h: number) => {
    const pad = 8;
    const maxX = Math.max(pad, window.innerWidth - w - pad);
    const maxY = Math.max(pad, window.innerHeight - h - pad);
    return {
      x: Math.min(Math.max(pad, x), maxX),
      y: Math.min(Math.max(pad, y), maxY),
    };
  };

  useEffect(() => {
    if (!mini) return;
    const onWinResize = () => {
      const el = dialog.current;
      const h = el?.offsetHeight || 66;
      const nextW = Math.min(miniWidth, Math.max(210, window.innerWidth - 16));
      if (nextW !== miniWidth) setMiniWidth(nextW);
      setMiniPos((prev) => (prev ? clampMini(prev.x, prev.y, nextW, h) : prev));
    };
    window.addEventListener("resize", onWinResize);
    return () => window.removeEventListener("resize", onWinResize);
  }, [mini, miniWidth]);

  const onMiniPointerDown = (e: React.PointerEvent<HTMLDialogElement>) => {
    if (!mini) return;
    const target = e.target as HTMLElement;
    if (target.closest("button, select, input, textarea, .taara-resize-handle")) return;
    const el = dialog.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    dragRef.current = {
      mode: "move",
      startX: e.clientX,
      startY: e.clientY,
      origX: rect.left,
      origY: rect.top,
      origW: rect.width,
    };
    el.setPointerCapture(e.pointerId);
    el.setAttribute("data-dragging", "true");
  };

  const onResizePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!mini) return;
    e.stopPropagation();
    const el = dialog.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    dragRef.current = {
      mode: "resize",
      startX: e.clientX,
      startY: e.clientY,
      origX: rect.left,
      origY: rect.top,
      origW: rect.width,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onMiniPointerMove = (e: React.PointerEvent<HTMLElement>) => {
    const d = dragRef.current;
    const el = dialog.current;
    if (!d || !el) return;
    if (d.mode === "move") {
      const next = clampMini(
        d.origX + (e.clientX - d.startX),
        d.origY + (e.clientY - d.startY),
        el.offsetWidth,
        el.offsetHeight,
      );
      setMiniPos(next);
    } else {
      const delta = d.startX - e.clientX;
      const maxW = Math.min(560, window.innerWidth - 16);
      const nextW = Math.min(maxW, Math.max(210, Math.round(d.origW + delta)));
      const rightEdge = d.origX + d.origW;
      const next = clampMini(rightEdge - nextW, d.origY, nextW, el.offsetHeight);
      setMiniWidth(nextW);
      setMiniPos(next);
    }
  };

  const onMiniPointerUp = () => {
    const d = dragRef.current;
    if (!d) return;
    dragRef.current = null;
    dialog.current?.removeAttribute("data-dragging");
    if (miniPos) {
      try { localStorage.setItem("paperbull.taara.pos", JSON.stringify(miniPos)); } catch { /* ignore */ }
    }
    try { localStorage.setItem("paperbull.taara.width", String(miniWidth)); } catch { /* ignore */ }
  };

  const mutedRef = useRef(false);
  mutedRef.current = muted;

  const wsRef = useRef<WebSocket | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const screenTimerRef = useRef<number | null>(null);
  const screenVideoRef = useRef<HTMLVideoElement | null>(null);
  const screenCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const outputCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const nextPlayTimeRef = useRef(0);
  const activeSourcesRef = useRef<AudioBufferSourceNode[]>([]);
  const speakingTimerRef = useRef<number | null>(null);

  const stopScreenShare = () => {
    if (screenTimerRef.current) {
      window.clearInterval(screenTimerRef.current);
      screenTimerRef.current = null;
    }
    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach((t) => {
        try { t.stop(); } catch { /* ignore */ }
      });
      screenStreamRef.current = null;
    }
    if (screenVideoRef.current) {
      screenVideoRef.current.srcObject = null;
      screenVideoRef.current = null;
    }
    setSharing(false);
  };

  const toggleScreenShare = async () => {
    if (sharing) {
      stopScreenShare();
      return;
    }
    const socket = wsRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN || screenStreamRef.current) return;
    try {
      const displayStream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 2, max: 5 } },
        audio: false,
      });
      if (socket !== wsRef.current || screenStreamRef.current) {
        displayStream.getTracks().forEach(t => t.stop());
        return;
      }
      screenStreamRef.current = displayStream;

      const track = displayStream.getVideoTracks()[0];
      track.onended = () => {
        if (screenStreamRef.current === displayStream) stopScreenShare();
      };
      const video = document.createElement("video");
      video.srcObject = displayStream;
      video.muted = true;
      video.playsInline = true;
      await video.play();
      if (socket !== wsRef.current || screenStreamRef.current !== displayStream) return;
      screenVideoRef.current = video;

      if (!screenCanvasRef.current) {
        screenCanvasRef.current = document.createElement("canvas");
      }

      const sendFrame = () => {
        const ws = wsRef.current;
        const vid = screenVideoRef.current;
        const canvas = screenCanvasRef.current;
        if (!ws || ws.readyState !== WebSocket.OPEN || !vid || !canvas) return;
        if (!vid.videoWidth || !vid.videoHeight) return;

        const maxW = 1024;
        const scale = Math.min(1, maxW / vid.videoWidth);
        const w = Math.max(1, Math.round(vid.videoWidth * scale));
        const h = Math.max(1, Math.round(vid.videoHeight * scale));
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.drawImage(vid, 0, 0, w, h);

        const dataUrl = canvas.toDataURL("image/jpeg", 0.6);
        const b64 = dataUrl.split(",")[1];
        if (b64) {
          ws.send(JSON.stringify({ type: "image", mimeType: "image/jpeg", data: b64 }));
        }
      };

      setSharing(true);
      setMini(true);
      // Send first frame right away, then 1 frame every 2s (0.5 FPS) to stay light on free-tier quota
      sendFrame();
      screenTimerRef.current = window.setInterval(sendFrame, 2000);
    } catch (err: any) {
      if (socket !== wsRef.current) return;
      stopScreenShare();
      if (err?.name !== "NotAllowedError" && err?.name !== "AbortError") {
        setToolQuery("Screen sharing unavailable");
      }
    }
  };

  const stopPlayback = () => {
    activeSourcesRef.current.forEach((src) => {
      src.onended = null;
      try { src.stop(); } catch { /* ignore */ }
    });
    activeSourcesRef.current = [];
    if (outputCtxRef.current) {
      nextPlayTimeRef.current = outputCtxRef.current.currentTime;
    }
    if (speakingTimerRef.current) {
      window.clearTimeout(speakingTimerRef.current);
      speakingTimerRef.current = null;
    }
  };

  const enqueuePcm24k = (arrayBuffer: ArrayBuffer) => {
    const ctx = outputCtxRef.current;
    if (!ctx) return;
    if (ctx.state === "suspended") {
      ctx.resume().catch(() => {});
    }
    const int16 = new Int16Array(arrayBuffer);
    if (int16.length === 0) return;

    const audioBuf = ctx.createBuffer(1, int16.length, 24000);
    const channel = audioBuf.getChannelData(0);
    for (let i = 0; i < int16.length; i++) {
      channel[i] = int16[i] / 0x8000;
    }

    const src = ctx.createBufferSource();
    src.buffer = audioBuf;
    src.connect(analyser.current ?? ctx.destination);

    const startAt = Math.max(ctx.currentTime + 0.02, nextPlayTimeRef.current);
    src.start(startAt);
    nextPlayTimeRef.current = startAt + audioBuf.duration;
    activeSourcesRef.current.push(src);

    src.onended = () => {
      activeSourcesRef.current = activeSourcesRef.current.filter((s) => s !== src);
      if (activeSourcesRef.current.length === 0) {
        setState((prev) => (prev === "speaking" ? "listening" : prev));
      }
    };
    setState("speaking");
  };

  useEffect(() => {
    const node = dialog.current!;
    if (mini) node.show();
    else node.showModal();
    return () => node.close();
  }, [mini]);

  useEffect(() => {
    if (captions.current) captions.current.scrollTop = captions.current.scrollHeight;
  }, [userText, aiText, mini]);

  useEffect(() => {
    let cancelled = false;
    let frame = 0;
    let timeout = 0;
    setState("connecting");
    setErrorMsg(null);
    setToolQuery(null);
    setUserText("");
    setAiText("");

    const release = () => {
      if (cancelled) return;
      cancelled = true;
      window.clearTimeout(timeout);
      cancelAnimationFrame(frame);
      stopPlayback();
      stopScreenShare();
      processorRef.current?.disconnect();
      processorRef.current = null;
      analyser.current = null;
      void outputCtxRef.current?.close();
      outputCtxRef.current = null;
      micStreamRef.current?.getTracks().forEach(t => t.stop());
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
          fail("Microphone access requires HTTPS or localhost.");
          return;
        }
        const ctx = new AudioContext();
        outputCtxRef.current = ctx;
        void ctx.resume().catch(() => fail("Audio playback blocked. Try again."));
        const meter = ctx.createAnalyser();
        meter.fftSize = 512;
        meter.connect(ctx.destination);
        analyser.current = meter;
        const samples = new Float32Array(meter.fftSize);
        let micLevel = 0;
        const animate = () => {
          meter.getFloatTimeDomainData(samples);
          let peak = activeSourcesRef.current.length || mutedRef.current ? 0 : micLevel;
          for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
          dialog.current?.style.setProperty("--level", String(Math.min(1, peak * 3)));
          frame = requestAnimationFrame(animate);
        };
        if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) animate();
        // Skip capture if Strict Mode already disposed this effect.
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
        const ws = new WebSocket(getVoiceWsUrl(voice, persona, voiceInstructions, !greeted.current, thread.current));
        timeout = window.setTimeout(() => fail("Taara took too long to connect."), 30000);
        ws.binaryType = "arraybuffer";
        wsRef.current = ws;

        ws.onmessage = (event) => {
          if (cancelled) return;
          if (event.data instanceof ArrayBuffer) {
            enqueuePcm24k(event.data);
            return;
          }
          try {
            const msg = JSON.parse(event.data);
            if (msg.type === "ready") {
              window.clearTimeout(timeout);
              thread.current = msg.thread_id ?? thread.current;
              greeted.current = true;
              setState("listening");
              const inCtx = ctx;
              const source = inCtx.createMediaStreamSource(stream);
              const processor = inCtx.createScriptProcessor(4096, 1, 1);
              processorRef.current = processor;
              processor.onaudioprocess = (ev) => {
                if (cancelled || mutedRef.current || ws.readyState !== WebSocket.OPEN) return;
                const audio = ev.inputBuffer.getChannelData(0);
                micLevel = 0;
                for (const sample of audio) micLevel = Math.max(micLevel, Math.abs(sample));
                const pcm16 = downsampleToInt16(audio, inCtx.sampleRate, 16000);
                ws.send(pcm16);
              };
              source.connect(processor);
              processor.connect(inCtx.destination);
            } else if (msg.type === "user_transcript") {
              if (speakingTimerRef.current) {
                clearTimeout(speakingTimerRef.current);
                speakingTimerRef.current = null;
                setUserText("");
                setAiText("");
              }
              setUserText((prev) => `${prev}${msg.text}`);
            } else if (msg.type === "ai_transcript") {
              setAiText((prev) => `${prev}${msg.text}`);
            } else if (msg.type === "tool_start") {
              setToolQuery(msg.status || msg.query || "Running AEGIS...");
              setState("thinking");
            } else if (msg.type === "tool_end") {
              setToolQuery(null);
              setState("listening");
            } else if (msg.type === "interrupted") {
              stopPlayback();
              setState("listening");
            } else if (msg.type === "turn_complete") {
              if (activeSourcesRef.current.length === 0) {
                setState("listening");
              }
              if (speakingTimerRef.current) clearTimeout(speakingTimerRef.current);
              speakingTimerRef.current = window.setTimeout(() => {
                speakingTimerRef.current = null;
                setUserText("");
                setAiText("");
              }, 3500);
            } else if (msg.type === "error") {
              fail(msg.message || "Voice error.");
            }
          } catch {
            fail("Unable to process Taara audio.");
          }
        };
        ws.onerror = () => fail("Could not connect to Taara.");
        ws.onclose = () => fail("Taara disconnected.");
      } catch (err) {
        fail(err instanceof DOMException && err.name === "NotAllowedError"
          ? "Allow microphone access to talk to Taara."
          : "Could not start Taara. Check your microphone.");
      }
    };

    void start();
    return release;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voice, persona, voiceInstructions, attempt]);

  const status = errorMsg ?? (state === "connecting" ? "Connecting…"
    : state === "speaking" ? "Speaking" : toolQuery || (muted ? "Mic off" : "Listening"));
  const canShare = typeof navigator.mediaDevices?.getDisplayMedia === "function";

  const miniStyle = mini
    ? {
        width: `min(${miniWidth}px, calc(100vw - 16px))`,
        ...(miniPos
          ? { left: `${miniPos.x}px`, top: `${miniPos.y}px`, right: "auto", bottom: "auto" }
          : {}),
      }
    : undefined;

  return (
    <dialog ref={dialog} aria-label="Taara voice assistant" className="taara-call"
      data-mini={mini} data-state={state} style={miniStyle}
      onPointerDown={onMiniPointerDown} onPointerMove={onMiniPointerMove}
      onPointerUp={onMiniPointerUp} onPointerCancel={onMiniPointerUp}
      onCancel={onClose}>
      {mini && (
        <div
          className="taara-resize-handle"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize Taara bar"
          title="Drag to resize"
          onPointerDown={onResizePointerDown}
          onPointerMove={onMiniPointerMove}
          onPointerUp={onMiniPointerUp}
          onPointerCancel={onMiniPointerUp}
        />
      )}
      <div className="taara-toolbar">
        {!mini && <TaaraVoiceSelect value={voice} onChange={setVoice} />}
        <button type="button" onClick={(e) => { e.currentTarget.blur(); setMini(!mini); }}
          aria-label={mini ? "Expand Taara" : "Minimize Taara"} title={mini ? "Expand" : "Minimize"}>
          {mini ? <Maximize2 /> : <Minimize2 />}
        </button>
      </div>
      <div className="taara-center">
        <div className="taara-orb"><TaaraIcon /></div>
        <div className="taara-info">
          <strong>Taara</strong>
          <div role="status">{status}</div>
        </div>
      </div>
      {!mini && <div className="taara-captions" ref={captions}>
        {userText && <p>{userText}</p>}
        {aiText && <p>{aiText}</p>}
      </div>}
      <div className="taara-controls">
        {errorMsg ? (
          <button type="button" className="taara-retry" onClick={() => retry(n => n + 1)}>Retry</button>
        ) : <>
          <button type="button" aria-label={muted ? "Unmute" : "Mute"} title={muted ? "Unmute" : "Mute"}
            aria-pressed={muted} onClick={() => setMuted(value => !value)}>
            {muted ? <MicOff /> : <Mic />}
          </button>
          {canShare && <button type="button" onClick={toggleScreenShare} disabled={state === "connecting"}
            aria-pressed={sharing} aria-label={sharing ? "Stop sharing" : "Share screen"}
            title={sharing ? "Stop sharing" : "Share screen"}>
            {sharing ? <MonitorOff /> : <Monitor />}
          </button>}
        </>}
        <button type="button" className="taara-end" onClick={onClose} title="End call" aria-label="End call"><PhoneOff /></button>
      </div>
    </dialog>
  );
}
