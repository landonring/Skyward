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
import os
import re
import sys
import time
import shutil
import asyncio

from . import ai, config, feeds

try:
    import numpy as np
    from faster_whisper import WhisperModel
    _WHISPER_OK = True
except Exception:  # noqa: BLE001
    _WHISPER_OK = False

_model = None
_model_lock = asyncio.Lock()


def _find_ffmpeg():
    """Locate an ffmpeg binary.

    System ffmpeg first, then the static build shipped by the imageio-ffmpeg
    package (installed with requirements.txt), so the transcript works on a
    machine with no Homebrew ffmpeg.
    """
    on_path = shutil.which("ffmpeg")
    if on_path:
        return on_path
    try:
        import imageio_ffmpeg
        exe = imageio_ffmpeg.get_ffmpeg_exe()
        if exe and os.path.isfile(exe):
            return exe
    except Exception:  # noqa: BLE001 - optional dependency
        pass
    return None


_FFMPEG = _find_ffmpeg()
_FFMPEG_OK = _FFMPEG is not None

# LiveATC's Icecast edge: direct mount, plain HTTP, no Cloudflare hop and no
# hotlink headers (it stalls when Referer/Origin are sent).
_UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
       "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36")


def whisper_available():
    return _WHISPER_OK


async def ollama_available(api_key=None):
    ok, _detail = await probe_ai(api_key)
    return ok


_probe_cache = {"at": 0.0, "val": None}


async def probe_ai(api_key=None):
    """(is_reachable, reason) — shown in Settings when the model can't answer.

    Works for every provider: the check is a one-word completion, because
    listing models doesn't prove a key or a quota is good. Cached briefly —
    starting a transcript must not wait on a cold AI model.
    """
    if not api_key and not ai.configured():
        return False, "no AI provider configured (speech-to-text still works without one)"
    now = time.time()
    if not api_key and _probe_cache["val"] and now - _probe_cache["at"] < 120:
        return _probe_cache["val"]
    try:
        await ai.complete("Reply with the single word: ok", api_key=api_key,
                          timeout=40.0)
        res = (True, None)
    except ai.AIError as e:
        print("[ai] probe failed: %s" % e, file=sys.stderr, flush=True)
        res = (False, str(e))
    except Exception as e:  # noqa: BLE001
        print("[ai] probe failed: %s: %s" % (type(e).__name__, e), file=sys.stderr, flush=True)
        res = (False, "%s: %s" % (type(e).__name__, e))
    if not api_key:
        _probe_cache.update(at=now, val=res)
    return res


# Backwards-compatible name: the rest of the app asks "is the explainer up?".
async def probe_ollama(api_key=None):
    return await probe_ai(api_key)


async def capability(api_key=None):
    st = ai.settings()
    ok, err = await probe_ai(api_key)
    return {
        "whisper": _WHISPER_OK,
        "ffmpeg": _FFMPEG_OK,
        "whisper_model": config.WHISPER_MODEL,
        "ollama": ok,               # kept: the settings UI reads this field
        "ollama_model": st["model"],
        "ollama_error": err,
        "ai_provider": st["provider"],
        "ai_model": st["model"],
        "ai_configured": ok,
    }


async def _get_model():
    global _model
    if _model is not None:
        return _model
    async with _model_lock:
        if _model is None:
            loop = asyncio.get_running_loop()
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


# Pilot phrasings: they are asking for something or reading back.
_PILOT_WORDS = ("ready for", "ready to", "request", "requesting", "with you",
                "checking in", "roger", "wilco", "say again")
# Controller phrasings: instructions and clearances.
_CTRL_WORDS = ("cleared", "contact", "taxi", "hold short", "climb", "descend",
               "turn", "expect", "line up", "traffic", "squawk", "maintain",
               "advise", "reduce speed")
_POSITIONS = ("tower", "ground", "approach", "departure", "center", "clearance")

_AIRLINE = re.compile(r"\b([A-Z]{2,8})\s?(\d{1,4})\b")
_REGNUM = re.compile(r"\b(N\d{1,5}[A-Z]{0,2})\b")
_NOT_A_CALLSIGN = {"GROUND", "TOWER", "APPROACH", "CENTER", "DEPARTURE",
                   "CLEARANCE", "RUNWAY", "FLIGHT", "LEVEL", "POINT", "SPEED",
                   "HEADING", "ALTITUDE"}


def _callsign(up):
    """An airline call ("DELTA 421" -> DELTA421) or a tail number (N172SP)."""
    m = _REGNUM.search(up)
    if m:
        return m.group(1)
    for m in _AIRLINE.finditer(up):
        if m.group(1) in _NOT_A_CALLSIGN:
            continue
        return m.group(1) + m.group(2)
    return None

_AI_COOLDOWN = [0.0]      # after a provider failure, stop retrying for a while


def _heuristic(text):
    """Keyless fallback for the explainer.

    Speech-to-text itself never needed a key; this keeps the speaker labels and
    callsigns useful when no AI provider is configured (or a key stops working)
    by reading the phrasing ATC and pilots actually use.
    """
    t = (text or "").strip()
    up = t.upper()
    low = t.lower()
    callsign = _callsign(up)
    if any(w in low for w in _PILOT_WORDS):
        speaker = "PILOT"
    elif any(w in low for w in _CTRL_WORDS):
        speaker = "CONTROLLER"
    elif any(w in low for w in _POSITIONS):
        speaker = "CONTROLLER"
    elif callsign:
        speaker = "PILOT"
    else:
        speaker = None
    return {"speaker": speaker, "callsign": callsign, "explain": None}


async def _explain(text, context, api_key=None):
    """Ask Skyward Bot to label speaker, extract callsign, and explain in plain English.

    Optional by design: with no provider configured the keyless heuristic above
    answers instead, so transcription keeps working with no API key at all."""
    if not api_key and not ai.configured():
        return _heuristic(text)
    if not api_key and time.time() < _AI_COOLDOWN[0]:
        # The provider just failed: don't make every transmission wait on it.
        return _heuristic(text)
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
        raw = await ai.complete(prompt, api_key=api_key, timeout=12.0)
        raw = raw.strip()
        if raw.startswith("```"):
            raw = raw.strip("`")
            raw = raw[raw.find("{"):] if "{" in raw else raw
        data = json.loads(raw[raw.find("{"):raw.rfind("}") + 1])
    except Exception:  # noqa: BLE001 - a noisy model must not kill the transcript
        if not api_key:
            _AI_COOLDOWN[0] = time.time() + 300
        return _heuristic(text)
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
        yield {"type": "error", "message": "Speech-to-text isn't installed — run ./start.sh so it installs faster-whisper."}
        return
    if not _FFMPEG_OK:
        yield {"type": "error", "message": "ffmpeg wasn't found — run ./start.sh (it installs imageio-ffmpeg) or install ffmpeg."}
        return

    # Don't spawn a second upstream connection (ffmpeg) to a stream host that
    # just proved unreachable — the proxy already remembers the failure.
    cold = feeds.blocked_reason(feed_id)
    if cold:
        yield {"type": "error", "message": "ATC audio unavailable — %s" % cold}
        return

    yield {"type": "status", "message": "loading speech model (%s)…" % config.WHISPER_MODEL}
    model = await _get_model()
    yield {"type": "status", "message": "listening — transcribing live ATC"}

    url = "http://audio.liveatc.net/%s" % feed_id
    # Bare UA on purpose: this edge drops connections for long browser UAs.
    headers = "User-Agent: Mozilla/5.0\r\n"
    proc = await asyncio.create_subprocess_exec(
        _FFMPEG, "-hide_banner", "-loglevel", "error",
        "-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "2",
        "-headers", headers, "-i", url,
        "-ac", "1", "-ar", "16000", "-f", "s16le", "-",
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
    )

    # Guard against a 0/negative TRANSCRIBE_WINDOW_SEC: a zero-length window
    # would make the `while len(buf) >= window_bytes` loop spin forever.
    window_bytes = 16000 * 2 * max(1, config.TRANSCRIBE_WINDOW_SEC)
    buf = bytearray()
    recent = []          # last few raw lines for context
    tracker = _SpeakerTracker()
    loop = asyncio.get_running_loop()
    try:
        while True:
            try:
                chunk = await asyncio.wait_for(proc.stdout.read(16384), timeout=35.0)
            except asyncio.TimeoutError:
                yield {"type": "error", "message": "audio stream stalled — feed may be offline."}
                break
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
        try:
            proc.kill()
            await proc.wait()
        except Exception:  # noqa: BLE001
            pass
