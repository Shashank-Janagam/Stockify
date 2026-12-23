import os
import logging
from threading import Lock
from langchain_groq import ChatGroq
from langchain_google_genai import ChatGoogleGenerativeAI
from dotenv import load_dotenv

log = logging.getLogger(__name__)
_key_lock = Lock()
_key_position = 0


def gemini_keys():
    """Read configured credentials without logging or duplicating aliases."""
    names = ["GEMINI_API_KEY", "GOOGLE_API_KEY"]
    names += [f"GEMINI_API_KEY{i}" for i in range(1, 5)]
    names += [f"GEMINI_API_KEY_{i}" for i in range(1, 5)]
    return list(dict.fromkeys(os.environ[name].strip() for name in names
                              if os.environ.get(name, "").strip()))


def next_gemini_key():
    """Balance client creation. Failed calls never switch credentials."""
    global _key_position
    with _key_lock:
        keys = gemini_keys()
        if not keys:
            raise ValueError("A Gemini API key is required for Gemini models.")
        key = keys[_key_position % len(keys)]
        _key_position += 1
        return key

# Load env from the Aegis directory
load_dotenv(os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), ".env"))


def get_llm(temperature=0.1, model: str = None, *, agent_cycle=False):
    """
    Factory function to return the exact LLM requested by the user.
    Strictly uses the specified model with ZERO rerouting or substitution.
    """
    has_gemini = bool(gemini_keys())
    groq_key = os.getenv("GROQ_API_KEY") or os.getenv("GROK_API_KEY")

    # 1. Determine requested model
    req_model = (model or os.getenv("AEGIS_MODEL") or "").strip()

    # 2. Determine provider (auto-detect from model name or .env)
    provider = os.getenv("AEGIS_LLM_PROVIDER", "").strip().lower()
    if req_model:
        if "gemini" in req_model.lower() or "gemma" in req_model.lower():
            provider = "gemini"
        elif any(k in req_model.lower() for k in ["llama", "groq", "mixtral", "openai", "gpt-oss", "qwen"]):
            provider = "groq"

    if not provider:
        provider = "gemini" if has_gemini else "groq"

    # 3. Instantiate LLM directly with the exact model name
    if provider == "gemini":
        gemini_key = next_gemini_key()
        model_name = req_model or "gemini-3.5-flash-lite"
        return ChatGoogleGenerativeAI(
            model=model_name,
            temperature=temperature,
            api_key=gemini_key,
            # Gemini rejects requests whose explicit deadline is below 10 seconds.
            **({"timeout": 10, "max_retries": 1} if agent_cycle else {}),
        )
    else:
        if not groq_key:
            raise ValueError("GROQ_API_KEY is required for Groq models.")
        model_name = req_model or "openai/gpt-oss-120b"
        return ChatGroq(
            model=model_name,
            temperature=temperature,
            api_key=groq_key,
            **({"timeout": 9, "max_retries": 0} if agent_cycle else {}),
        )
