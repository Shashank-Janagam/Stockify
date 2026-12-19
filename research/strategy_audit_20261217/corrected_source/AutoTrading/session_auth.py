"""Verify the same Firebase session or bearer token used by the web application."""
import asyncio
import json
import os
from functools import lru_cache
from fastapi import HTTPException

@lru_cache(maxsize=1)
def firebase_app():
    import firebase_admin
    from firebase_admin import credentials
    account = os.environ.get("FIREBASE_SERVICE_ACCOUNT_JSON")
    if not account:
        raise ValueError("Firebase service account is required")
    try:
        return firebase_admin.get_app("autotrading")
    except ValueError:
        return firebase_admin.initialize_app(credentials.Certificate(json.loads(account)), name="autotrading")

async def session_identity(connection):
    session = connection.cookies.get("session")
    authorization = connection.headers.get("authorization", "")
    if not session and not authorization.startswith("Bearer "):
        raise HTTPException(401, "Sign in before accessing trading sessions")
    def verify():
        from firebase_admin import auth
        app=firebase_app()
        decoded=(auth.verify_session_cookie(session, check_revoked=True, app=app) if session else
                 auth.verify_id_token(authorization[7:].strip(), check_revoked=True, app=app))
        return decoded["uid"]
    try:
        return await asyncio.to_thread(verify)
    except Exception:
        raise HTTPException(401, "Invalid or expired trading session") from None
