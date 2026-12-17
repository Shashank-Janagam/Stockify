import os
import logging
from langchain_groq import ChatGroq
from langchain_google_genai import ChatGoogleGenerativeAI
from dotenv import load_dotenv

log = logging.getLogger(__name__)

# Load env from the Aegis directory
load_dotenv(os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), ".env"))


def get_llm(temperature=0.1, model: str = None):
    """
    Factory function to return the exact LLM requested by the user.
    Strictly uses the specified model with ZERO rerouting or substitution.
    """
    gemini_key = os.getenv("GEMINI_API_KEY") or os.getenv("GEMINI_API_KEY1") or os.getenv("GOOGLE_API_KEY")
    groq_key = os.getenv("GROQ_API_KEY") or os.getenv("GROK_API_KEY")

    # 1. Determine requested model
    req_model = (model or os.getenv("AEGIS_MODEL") or "").strip()

    # 2. Determine provider (auto-detect from model name or .env)
    provider = os.getenv("AEGIS_LLM_PROVIDER", "").strip().lower()
    if req_model:
        if "gemini" in req_model.lower():
            provider = "gemini"
        elif any(k in req_model.lower() for k in ["llama", "groq", "mixtral", "openai", "gpt-oss", "qwen"]):
            provider = "groq"

    if not provider:
        provider = "gemini" if gemini_key else "groq"

    # 3. Instantiate LLM directly with the exact model name
    if provider == "gemini":
        if not gemini_key:
            raise ValueError("GEMINI_API_KEY is required for Gemini models.")
        model_name = req_model or "gemini-3.5-flash-lite"
        return ChatGoogleGenerativeAI(
            model=model_name,
            temperature=temperature,
            api_key=gemini_key,
        )
    else:
        if not groq_key:
            raise ValueError("GROQ_API_KEY is required for Groq models.")
        model_name = req_model or "openai/gpt-oss-120b"
        return ChatGroq(
            model=model_name,
            temperature=temperature,
            api_key=groq_key,
        )
