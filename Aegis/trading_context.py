'''Keep Firebase credentials outside model inputs and checkpoints.'''
from contextlib import contextmanager
from contextvars import ContextVar

_login = ContextVar("trading_login", default=None)


@contextmanager
def trading_login(request, uid):
    session = request.cookies.get("session") if request else None
    bearer = request.headers.get("authorization", "") if request else ""
    headers = {}
    if session and all(c.isalnum() or c in ".-_" for c in session):
        headers = {"Cookie": "session=" + session}
    elif bearer.startswith("Bearer "):
        headers = {"Authorization": bearer}
    token = _login.set((uid, headers))
    try:
        yield
    finally:
        _login.reset(token)


def trading_headers(uid):
    login = _login.get()
    if not uid or not login or login[0] != uid or not login[1]:
        raise PermissionError("PaperBull login missing. Sign in to PaperBull again.")
    return login[1].copy()


def trading_error(response):
    status = response.status_code
    if status == 401:
        message = "PaperBull login could not be verified. Sign in to PaperBull again."
    elif status == 403:
        message = "This PaperBull account cannot access the requested session."
    else:
        try:
            message = response.json().get("detail")
        except (ValueError, AttributeError):
            message = None
        if not isinstance(message, str):
            message = "Trading session request failed."
    return {"error": f"HTTP {status} - {message}"}
