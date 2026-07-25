"""Owner-only admin auth: a single password (set via ADMIN_PASSWORD in .env),
session tokens kept in memory, checked via an httpOnly cookie. No accounts,
no database — this is a single-owner control panel, not a multi-user system.
"""
import hmac
import secrets
import time

from fastapi import Request, HTTPException

from . import config

COOKIE_NAME = "skyward_admin"
_SESSION_TTL = 60 * 60 * 12   # 12 hours
_sessions = {}   # token -> expiry ts


def enabled():
    return bool(config.ADMIN_PASSWORD)


def check_password(password):
    if not enabled():
        return False
    return hmac.compare_digest((password or "").strip(), config.ADMIN_PASSWORD)


def create_session():
    token = secrets.token_urlsafe(32)
    _sessions[token] = time.time() + _SESSION_TTL
    return token


def _valid(token):
    exp = _sessions.get(token)
    if not exp:
        return False
    if time.time() > exp:
        _sessions.pop(token, None)
        return False
    return True


def destroy_session(token):
    _sessions.pop(token, None)


def require_admin(request: Request):
    token = request.cookies.get(COOKIE_NAME)
    if not token or not _valid(token):
        raise HTTPException(status_code=401, detail="admin login required")
    return True
