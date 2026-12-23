"""
Standalone Gemini Live TWO-WAY Voice Chat test (safe to delete anytime).

- Listens to your microphone (16kHz mono PCM int16) and streams it live to Gemini Live.
- Plays Gemini's voice response live through your speakers (24kHz mono PCM int16).
- Prints live transcripts for both you and Gemini.
- Supports barge-in / interruption (flushes speaker buffer when you speak over Gemini).
- Loads API keys from Aegis/.env (never prints keys).

Usage:
    python Stockify/test_gemini_live.py
    (Press Ctrl+C to stop)
"""

import asyncio
import base64
import json
import os
import queue
import sys

import numpy as np
import sounddevice as sd
import websockets

# Load Aegis/.env without importing the rest of Aegis
AEGIS_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "Aegis")
env_path = os.path.join(AEGIS_DIR, ".env")
if os.path.exists(env_path):
    with open(env_path, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))

KEY_NAMES = (
    ["GEMINI_API_KEY", "GOOGLE_API_KEY"]
    + [f"GEMINI_API_KEY{i}" for i in range(1, 5)]
    + [f"GEMINI_API_KEY_{i}" for i in range(1, 5)]
)
KEYS = list(dict.fromkeys(
    os.environ[n].strip() for n in KEY_NAMES if os.environ.get(n, "").strip()
))

MODEL = os.environ.get("GEMINI_LIVE_MODEL", "gemini-live-1").strip() or "gemini-live-1"
INPUT_RATE = 16000
OUTPUT_RATE = 24000
INPUT_CHUNK = 1600  # 100ms at 16kHz


async def run_voice_session(api_key: str):
    url = (
        "wss://generativelanguage.googleapis.com/ws/"
        "google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent"
        f"?key={api_key}"
    )

    mic_queue: asyncio.Queue[bytes] = asyncio.Queue(maxsize=50)
    speaker_buf: "queue.Queue[bytes]" = queue.Queue()
    loop = asyncio.get_running_loop()

    def clear_speaker():
        while not speaker_buf.empty():
            try:
                speaker_buf.get_nowait()
            except queue.Empty:
                break

    def mic_callback(indata, frames, time_info, status):
        pcm = indata.copy().tobytes()
        try:
            loop.call_soon_threadsafe(mic_queue.put_nowait, pcm)
        except Exception:
            pass

    speaker_stream = sd.OutputStream(samplerate=OUTPUT_RATE, channels=1, dtype="int16")
    mic_stream = sd.InputStream(
        samplerate=INPUT_RATE,
        channels=1,
        dtype="int16",
        blocksize=INPUT_CHUNK,
        callback=mic_callback,
    )

    def speaker_worker():
        while True:
            chunk = speaker_buf.get()
            if chunk is None:
                break
            samples = np.frombuffer(chunk, dtype=np.int16)
            if samples.size > 0:
                speaker_stream.write(samples)

    import threading
    spk_thread = threading.Thread(target=speaker_worker, daemon=True)

    async with websockets.connect(url, open_timeout=10, close_timeout=5, max_size=None) as ws:
        await ws.send(json.dumps({
            "setup": {
                "model": f"models/{MODEL}",
                "generationConfig": {
                    "responseModalities": ["AUDIO"],
                    "speechConfig": {
                        "voiceConfig": {
                            "prebuiltVoiceConfig": {"voiceName": "Aoede"}
                        }
                    },
                },
                "systemInstruction": {
                    "parts": [{
                        "text": "You are a concise, friendly voice assistant. Keep replies short and conversational."
                    }]
                },
                "inputAudioTranscription": {},
                "outputAudioTranscription": {},
            }
        }))

        setup_msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=10))
        if "setupComplete" not in setup_msg:
            raise RuntimeError(f"Unexpected setup response: {setup_msg}")

        speaker_stream.start()
        mic_stream.start()
        spk_thread.start()

        print(f"Connected to {MODEL}. Speak into your mic! (Press Ctrl+C to stop)\n")

        async def send_mic():
            while True:
                pcm = await mic_queue.get()
                await ws.send(json.dumps({
                    "realtimeInput": {
                        "audio": {
                            "data": base64.b64encode(pcm).decode("ascii"),
                            "mimeType": f"audio/pcm;rate={INPUT_RATE}",
                        }
                    }
                }))

        async def recv_gemini():
            user_line_open = False
            ai_line_open = False
            async for raw in ws:
                msg = json.loads(raw)
                sc = msg.get("serverContent") or {}

                if sc.get("interrupted"):
                    clear_speaker()
                    if ai_line_open:
                        print(" [interrupted]")
                        ai_line_open = False

                in_tx = (sc.get("inputTranscription") or {}).get("text")
                if in_tx:
                    if ai_line_open:
                        print()
                        ai_line_open = False
                    if not user_line_open:
                        print("You: ", end="", flush=True)
                        user_line_open = True
                    print(in_tx, end="", flush=True)

                model_turn = sc.get("modelTurn") or {}
                for part in model_turn.get("parts") or []:
                    inline = part.get("inlineData") or {}
                    data = inline.get("data")
                    if data:
                        speaker_buf.put(base64.b64decode(data))

                out_tx = (sc.get("outputTranscription") or {}).get("text")
                if out_tx:
                    if user_line_open:
                        print()
                        user_line_open = False
                    if not ai_line_open:
                        print("Gemini: ", end="", flush=True)
                        ai_line_open = True
                    print(out_tx, end="", flush=True)

                if sc.get("turnComplete"):
                    if user_line_open or ai_line_open:
                        print()
                        user_line_open = False
                        ai_line_open = False

        send_task = asyncio.create_task(send_mic())
        recv_task = asyncio.create_task(recv_gemini())
        try:
            await asyncio.gather(send_task, recv_task)
        finally:
            send_task.cancel()
            recv_task.cancel()
            speaker_buf.put(None)
            mic_stream.stop()
            mic_stream.close()
            speaker_stream.stop()
            speaker_stream.close()


async def main():
    if not KEYS:
        print("ERROR: No GEMINI_API_KEY / GOOGLE_API_KEY found in Aegis/.env.")
        sys.exit(1)

    for idx, key in enumerate(KEYS, 1):
        try:
            print(f"Trying key #{idx} ({MODEL})...")
            await run_voice_session(key)
            return
        except KeyboardInterrupt:
            print("\nStopped.")
            return
        except Exception as e:
            print(f"Key #{idx} failed: {type(e).__name__}: {e}")


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        print("\nStopped.")
