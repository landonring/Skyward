"""One AI client for any provider.

Works with OpenAI, Anthropic, Google Gemini, Groq, OpenRouter, Mistral,
DeepSeek, xAI, Together, a local LM Studio, or Ollama (local and hosted).

Provider selection:
  * AI_PROVIDER in .env wins (`openai`, `anthropic`, `google`, `groq`, ...)
  * otherwise the key's shape decides: sk-ant- → Anthropic, AIza → Google,
    gsk_ → Groq, sk-or- → OpenRouter, sk- → OpenAI
  * AI_BASE_URL turns any OpenAI-compatible endpoint into a provider
  * with no key at all it uses a local Ollama if one is running

Nothing here is required for speech-to-text: the transcript falls back to a
keyless local path when no provider is configured.
"""
import httpx

from . import config

# provider -> (base url, default model)
PROVIDERS = {
    "openai": ("https://api.openai.com/v1", "gpt-4o-mini"),
    "groq": ("https://api.groq.com/openai/v1", "llama-3.3-70b-versatile"),
    "openrouter": ("https://openrouter.ai/api/v1", "openai/gpt-4o-mini"),
    "mistral": ("https://api.mistral.ai/v1", "mistral-small-latest"),
    "deepseek": ("https://api.deepseek.com/v1", "deepseek-chat"),
    "xai": ("https://api.x.ai/v1", "grok-2-latest"),
    "together": ("https://api.together.xyz/v1", "meta-llama/Llama-3.3-70B-Instruct-Turbo"),
    "lmstudio": ("http://localhost:1234/v1", "local-model"),
    "anthropic": ("https://api.anthropic.com", "claude-3-5-haiku-latest"),
    "google": ("https://generativelanguage.googleapis.com/v1beta", "gemini-2.0-flash"),
}

ANTHROPIC_VERSION = "2023-06-01"


class AIError(RuntimeError):
    pass


def _guess_provider(key, provider):
    p = (provider or getattr(config, "AI_PROVIDER", "") or "").strip().lower()
    if p and p != "auto":
        return p
    k = key or ""
    if k.startswith("sk-ant-"):
        return "anthropic"
    if k.startswith("AIza"):
        return "google"
    if k.startswith("gsk_"):
        return "groq"
    if k.startswith("sk-or-"):
        return "openrouter"
    if k.startswith("sk-"):
        return "openai"
    if getattr(config, "AI_BASE_URL", ""):
        return "custom"
    return "ollama"


def resolve(api_key=None, provider=None, model=None):
    """(provider, base_url, model, key) for this call."""
    key = (api_key or getattr(config, "AI_API_KEY", "") or "").strip()
    p = _guess_provider(key, provider)
    if p == "ollama":
        base = getattr(config, "OLLAMA_HOST", "http://localhost:11434")
        mdl = model or getattr(config, "OLLAMA_MODEL", "llama3.1:8b")
        return p, base, mdl, key or getattr(config, "OLLAMA_API_KEY", "")
    if p == "custom":
        base = getattr(config, "AI_BASE_URL", "").rstrip("/")
        mdl = model or getattr(config, "AI_MODEL", "") or "local-model"
        return p, base, mdl, key
    base, default_model = PROVIDERS.get(p, PROVIDERS["openai"])
    return p, base, (model or getattr(config, "AI_MODEL", "") or default_model), key


def configured():
    """True when a real provider is available (a key, or a local Ollama)."""
    p, _base, _model, key = resolve()
    return bool(key) or p == "ollama"


def settings():
    p, base, model, key = resolve()
    return {
        "provider": p,
        "model": model,
        "base_url": base,
        "has_key": bool(key),
        "ollama_mode": p == "ollama",
    }


async def list_ollama_models(base):
    try:
        async with httpx.AsyncClient(timeout=5.0) as c:
            r = await c.get(base + "/api/tags")
            r.raise_for_status()
            return [m.get("name") for m in (r.json().get("models") or [])][:20]
    except Exception:  # noqa: BLE001 - optional
        return []


async def complete(prompt, system=None, api_key=None, provider=None,
                   model=None, timeout=90.0):
    """Ask the configured model. Returns the text, or raises AIError."""
    p, base, mdl, key = resolve(api_key, provider, model)
    headers = {"Content-Type": "application/json"}
    try:
        async with httpx.AsyncClient(timeout=timeout) as c:
            if p == "anthropic":
                headers.update({"x-api-key": key, "anthropic-version": ANTHROPIC_VERSION})
                body = {
                    "model": mdl, "max_tokens": 400,
                    "messages": [{"role": "user", "content": prompt}],
                }
                if system:
                    body["system"] = system
                r = await c.post(base + "/v1/messages", json=body, headers=headers)
                r.raise_for_status()
                parts = r.json().get("content") or []
                return "".join(x.get("text", "") for x in parts).strip()

            if p == "google":
                url = "%s/models/%s:generateContent?key=%s" % (base, mdl, key)
                body = {"contents": [{"parts": [{"text": prompt}]}]}
                if system:
                    body["systemInstruction"] = {"parts": [{"text": system}]}
                r = await c.post(url, json=body, headers={"Content-Type": "application/json"})
                r.raise_for_status()
                cands = r.json().get("candidates") or []
                if not cands:
                    raise AIError("empty response")
                return "".join(x.get("text", "") for x in cands[0]["content"]["parts"]).strip()

            if p == "ollama":
                if key:
                    headers["Authorization"] = "Bearer %s" % key
                body = {"model": mdl, "prompt": (system + "\n\n" + prompt) if system else prompt,
                        "stream": False}
                r = await c.post(base + "/api/generate", json=body, headers=headers)
                r.raise_for_status()
                return (r.json().get("response") or "").strip()

            # Everything else speaks the OpenAI chat-completions dialect.
            if key:
                headers["Authorization"] = "Bearer %s" % key
            if p == "openrouter":
                headers["HTTP-Referer"] = "http://localhost:8011"
                headers["X-Title"] = "Skyward"
            messages = ([{"role": "system", "content": system}] if system else []) + \
                       [{"role": "user", "content": prompt}]
            r = await c.post(base + "/chat/completions", headers=headers,
                             json={"model": mdl, "messages": messages, "temperature": 0.3})
            r.raise_for_status()
            data = r.json()
            choices = data.get("choices") or []
            if not choices:
                raise AIError("empty response")
            return (choices[0].get("message") or {}).get("content", "").strip()
    except httpx.HTTPStatusError as e:
        detail = ""
        try:
            detail = e.response.text[:200]
        except Exception:  # noqa: BLE001
            pass
        raise AIError("%s %s: %s" % (p, e.response.status_code, detail or e.response.reason_phrase))
    except httpx.HTTPError as e:
        raise AIError("%s unreachable: %s" % (p, str(e) or type(e).__name__))
    except AIError:
        raise
    except Exception as e:  # noqa: BLE001
        raise AIError("%s failed: %s" % (p, e))
