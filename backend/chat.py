"""Ask-the-AI about the live airport situation ("Skyward Bot").

Stateless: the frontend passes a snapshot of the current airport state (traffic
counts, aircraft on the ground, recent ATC transcript) as `context`, and the
model answers the user's question grounded in it. Backed by Ollama — either a
local install, or Ollama's hosted cloud API when OLLAMA_API_KEY is configured.
"""
import httpx

from . import config

_SYSTEM = (
    "You are a friendly aviation assistant helping a beginner understand what is "
    "happening at an airport right now. Answer in 2-4 short sentences, plain "
    "English, no jargon dumps. Use ONLY the live data provided; if the answer "
    "isn't in the data, say you can't tell from the current data."
)


def _endpoint(api_key):
    """A visitor-supplied key (from their browser, never stored server-side)
    always means the hosted cloud API; otherwise use the server's own config
    (a local Ollama install, or the owner's own hosted key)."""
    if api_key:
        return "https://ollama.com", "gpt-oss:20b", {"Authorization": "Bearer %s" % api_key}
    return config.OLLAMA_HOST, config.OLLAMA_MODEL, config.OLLAMA_HEADERS


async def ask(question, context, api_key=None):
    host, model, headers = _endpoint(api_key)
    prompt = (
        _SYSTEM + "\n\n=== LIVE AIRPORT DATA ===\n" + (context or "(no data)") +
        "\n\n=== QUESTION ===\n" + question + "\n\n=== ANSWER ===\n"
    )
    try:
        async with httpx.AsyncClient(timeout=45.0, headers=headers) as c:
            r = await c.post(host + "/api/generate", json={
                "model": model, "prompt": prompt, "stream": False,
                "options": {"temperature": 0.3},
            })
            r.raise_for_status()
            return r.json().get("response", "").strip() or "(no answer)"
    except Exception as e:  # noqa: BLE001
        return "Skyward Bot is unavailable right now: %s" % e
