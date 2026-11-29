"""Ask-the-AI about the live airport situation ("Skyward Bot").

Stateless: the frontend passes a snapshot of the current airport state (traffic
counts, aircraft on the ground, recent ATC transcript) as `context`, and the
model answers the user's question grounded in it.

Backed by `backend.ai`, so any provider works: OpenAI, Anthropic, Google,
Groq, OpenRouter, Mistral, DeepSeek, xAI, Together, LM Studio or Ollama. A key
pasted by the visitor is used for that request only and never stored.
"""
from . import ai

_SYSTEM = (
    "You are a friendly aviation assistant helping a beginner understand what is "
    "happening at an airport right now. Answer in 2-4 short sentences, plain "
    "English, no jargon dumps. Use ONLY the live data provided; if the answer "
    "isn't in the data, say you can't tell from the current data."
)


async def ask(question, context, api_key=None, provider=None, model=None):
    """Return {'answer': str, 'error': str|None}.

    Errors are reported instead of swallowed: "unavailable" with no reason is
    impossible to act on when the service is a third-party API with quotas,
    bad keys and model-specific cold starts.
    """
    prompt = (
        "=== LIVE AIRPORT DATA ===\n" + (context or "(no data)") +
        "\n\n=== QUESTION ===\n" + question
    )
    try:
        text = await ai.complete(prompt, system=_SYSTEM, api_key=api_key,
                                 provider=provider, model=model)
    except ai.AIError as e:
        return {
            "answer": "Skyward Bot is unavailable right now.",
            "error": str(e),
        }
    except Exception as e:  # noqa: BLE001
        return {
            "answer": "Skyward Bot is unavailable right now.",
            "error": "%s: %s" % (type(e).__name__, e),
        }
    if not text:
        return {"answer": "(no answer)", "error": "the model returned an empty response"}
    return {"answer": text, "error": None}
