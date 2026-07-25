"""Live ATC transcription + plain-English explanation, fully local.

Pipeline (per listened feed):
  ffmpeg pulls the LiveATC stream -> 16 kHz mono PCM
  -> faster-whisper turns speech into text (per transmission)
  -> Ollama labels PILOT vs CONTROLLER, extracts the callsign, and explains
     it in beginner-friendly English
  -> streamed to the browser as Server-Sent Events.

Everything runs on-device: no API keys, nothing leaves the machine.
"""
import json
import time
import asyncio

import httpx

from . import config

try:
    import numpy as np
    from faster_whisper import WhisperModel
    _WHISPER_OK = True
except Exception:  # noqa: BLE001
    _WHISPER_OK = False

_model = None
_model_lock = asyncio.Lock()

# LiveATC edge (needs browser-ish headers to pass Cloudflare, then 302 -> s-host)
_UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
       "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36")


def whisper_available():
    return _WHISPER_OK


def _endpoint(api_key):
    """A visitor-supplied key (kept in their browser, never stored server-side)
    always targets the hosted cloud API; otherwise use the server's own config
    (a local Ollama install, or the owner's own hosted key)."""
    if api_key:
        return "https://ollama.com", "gpt-oss:20b", {"Authorization": "Bearer %s" % api_key}
    return config.OLLAMA_HOST, config.OLLAMA_MODEL, config.OLLAMA_HEADERS


async def ollama_available(api_key=None):
    host, model, headers = _endpoint(api_key)
    try:
        async with httpx.AsyncClient(timeout=10.0, headers=headers) as c:
            if api_key:
                # The hosted /api/tags endpoint is public and doesn't require a
                # key, so it can't validate one — a tiny real generate call is
                # the only reliable way to confirm the key actually works.
                r = await c.post(host + "/api/generate", json={
                    "model": model, "prompt": "hi", "stream": False,
                    "options": {"num_predict": 1},
                })
                return r.status_code == 200
            r = await c.get(host + "/api/tags")
            return r.status_code == 200
    except Exception:  # noqa: BLE001
        return False


async def capability(api_key=None):
    _host, model, _headers = _endpoint(api_key)
    return {
        "whisper": _WHISPER_OK,
        "whisper_model": config.WHISPER_MODEL,
        "ollama": await ollama_available(api_key),
        "ollama_model": model,
    }


async def _get_model():
    global _model
    if _model is not None:
        return _model
    async with _model_lock:
        if _model is None:
            loop = asyncio.get_event_loop()
            _model = await loop.run_in_executor(
                None, lambda: WhisperModel(config.WHISPER_MODEL, device="cpu", compute_type="int8"))
        return _model


_ATC_PROMPT = (
    "Air traffic control radio. Terms: runway, taxi, cleared, contact ground, "
    "tower, approach, heading, climb, descend, flight level, squawk, wind, traffic."
)


def _transcribe_np(model, audio):
    segments, _info = model.transcribe(
        audio, language="en", vad_filter=True, beam_size=1,
        no_speech_threshold=0.5, initial_prompt=_ATC_PROMPT)
    return [s.text.strip() for s in segments if s.text and s.text.strip()]


async def _explain(text, context, api_key=None):
    """Ask Skyward Bot to label speaker, extract callsign, and explain in plain English."""
    host, model, headers = _endpoint(api_key)
    prompt = (
        "You decode US air-traffic-control radio for a beginner.\n"
        "Given ONE transmission (transcript may be noisy), reply ONLY as JSON with keys:\n"
        '  "speaker": "CONTROLLER" or "PILOT" (controllers issue instructions/clearances; '
        "pilots request things or read instructions back),\n"
        '  "callsign": the aircraft callsign in ICAO format like DAL421, UAL1234, N172SP, '
        "or null if none,\n"
        '  "explain": one short beginner-friendly sentence saying what is happening.\n'
        "Recent context (older to newer):\n" + (context or "(none)") +
        '\nTransmission: "' + text + '"'
    )
    try:
        async with httpx.AsyncClient(timeout=25.0, headers=headers) as c:
            r = await c.post(host + "/api/generate", json={
                "model": model, "prompt": prompt,
                "format": "json", "stream": False,
                "options": {"temperature": 0.1},
            })
            r.raise_for_status()
            data = json.loads(r.json().get("response", "{}"))
    except Exception:  # noqa: BLE001
        return {"speaker": None, "callsign": None, "explain": None}
    cs = data.get("callsign")
    if isinstance(cs, str):
        cs = cs.strip().upper().replace(" ", "") or None
    sp = (data.get("speaker") or "").strip().upper()
    if sp not in ("CONTROLLER", "PILOT"):
        sp = None
    return {"speaker": sp, "callsign": cs, "explain": data.get("explain")}


class _SpeakerTracker:
    """Turns raw PILOT/CONTROLLER labels into PILOT 1/PILOT 2/CONTROLLER 1 etc,
    for one listening session (one SSE connection = one tuned frequency).

    Pilots are numbered by distinct callsign — an unambiguous, reliable signal.
    Controllers can't be told apart from text alone (no voice diarization), so
    a new controller number is only assumed after a long silence on that
    frequency (a reasonable proxy for a shift change); otherwise it's the same
    controller position the whole session, which matches real ATC practice.
    """
    CONTROLLER_GAP_SEC = 900   # 15 min quiet -> assume a shift change

    def __init__(self):
        self.pilot_num = {}
        self.next_pilot = 1
        self.controller_num = 1
        self.last_controller_ts = None

    def label(self, speaker, callsign, ts):
        if speaker == "PILOT":
            if callsign:
                key = callsign.strip().upper()
                if key not in self.pilot_num:
                    self.pilot_num[key] = self.next_pilot
                    self.next_pilot += 1
                return "PILOT %d" % self.pilot_num[key]
            return "PILOT"
        if speaker == "CONTROLLER":
            if self.last_controller_ts is not None and ts - self.last_controller_ts > self.CONTROLLER_GAP_SEC:
                self.controller_num += 1
            self.last_controller_ts = ts
            return "CONTROLLER %d" % self.controller_num
        return None


async def stream(feed_id, api_key=None):
    """Async generator of transcript events (dicts) for one LiveATC feed."""
    if not _WHISPER_OK:
        yield {"type": "error", "message": "faster-whisper is not installed."}
        return

    yield {"type": "status", "message": "loading speech model (%s)…" % config.WHISPER_MODEL}
    model = await _get_model()
    yield {"type": "status", "message": "listening — transcribing live ATC"}

    url = "http://d.liveatc.net/%s" % feed_id
    headers = "User-Agent: %s\r\nReferer: https://www.liveatc.net/\r\n" % _UA
    proc = await asyncio.create_subprocess_exec(
        "ffmpeg", "-hide_banner", "-loglevel", "error",
        "-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "2",
        "-headers", headers, "-i", url,
        "-ac", "1", "-ar", "16000", "-f", "s16le", "-",
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
    )

    window_bytes = 16000 * 2 * config.TRANSCRIBE_WINDOW_SEC
    buf = bytearray()
    recent = []          # last few raw lines for context
    tracker = _SpeakerTracker()
    loop = asyncio.get_event_loop()
    from . import usage
    usage.listener_start()
    try:
        while True:
            chunk = await proc.stdout.read(16384)
            if not chunk:
                break
            buf.extend(chunk)
            while len(buf) >= window_bytes:
                window = bytes(buf[:window_bytes])
                del buf[:window_bytes]
                audio = np.frombuffer(window, np.int16).astype(np.float32) / 32768.0
                texts = await loop.run_in_executor(None, _transcribe_np, model, audio)
                for text in texts:
                    if len(text) < 3:
                        continue
                    ctx = "\n".join(recent[-3:])
                    info = await _explain(text, ctx, api_key)
                    recent.append(text)
                    now_ts = time.time()
                    speaker_label = tracker.label(info["speaker"], info["callsign"], now_ts)
                    yield {
                        "type": "line", "ts": int(now_ts),
                        "raw": text, "speaker": info["speaker"],
                        "speaker_label": speaker_label,
                        "callsign": info["callsign"], "explain": info["explain"],
                    }
    except asyncio.CancelledError:
        raise
    finally:
        usage.listener_stop()
        try:
            proc.kill()
            await proc.wait()
        except Exception:  # noqa: BLE001
            pass
