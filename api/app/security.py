"""Code generation/normalisation, HMAC hashing, login-code encryption, rate limiter."""
from __future__ import annotations

import base64
import hashlib
import hmac
import re
import secrets
import threading
import time
from collections import deque

from cryptography.fernet import Fernet, InvalidToken

ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"  # Crockford base32
_ALIASES = str.maketrans({"O": "0", "I": "1", "L": "1"})
INVITE_LEN = 8
LOGIN_LEN = 16


def _random_code(n: int) -> str:
    return "".join(secrets.choice(ALPHABET) for _ in range(n))


def _groups(s: str, size: int = 4) -> str:
    return "-".join(s[i : i + size] for i in range(0, len(s), size))


def new_invite_code() -> str:
    return "PR-" + _groups(_random_code(INVITE_LEN))


def new_login_code() -> str:
    return _groups(_random_code(LOGIN_LEN))


def normalize_code(raw: str) -> str:
    """Case-insensitive; ignores spaces/dashes/other separators; Crockford aliases O->0, I/L->1."""
    return re.sub(r"[^A-Z0-9]", "", raw.upper()).translate(_ALIASES)


def normalize_invite(raw: str) -> str | None:
    c = normalize_code(raw)
    if len(c) == INVITE_LEN + 2 and c.startswith("PR"):
        c = c[2:]
    return c if len(c) == INVITE_LEN and set(c) <= set(ALPHABET) else None


def normalize_login(raw: str) -> str | None:
    c = normalize_code(raw)
    return c if len(c) == LOGIN_LEN and set(c) <= set(ALPHABET) else None


def hash_value(secret: str, purpose: str, value: str) -> str:
    return hmac.new(secret.encode(), f"{purpose}:{value}".encode(), hashlib.sha256).hexdigest()


def new_token() -> str:
    return secrets.token_urlsafe(32)  # 256 bits


def consteq(a: str, b: str) -> bool:
    return hmac.compare_digest(a.encode(), b.encode())


def _fernet(secret: str) -> Fernet:
    key = hmac.new(secret.encode(), b"paperreels:login-code-encryption", hashlib.sha256).digest()
    return Fernet(base64.urlsafe_b64encode(key))


def encrypt_code(secret: str, code: str) -> str:
    return _fernet(secret).encrypt(code.encode()).decode()


def decrypt_code(secret: str, blob: str) -> str | None:
    try:
        return _fernet(secret).decrypt(blob.encode()).decode()
    except (InvalidToken, ValueError):
        return None


class RateLimiter:
    """In-memory sliding window, per key."""

    def __init__(self, limit: int, window: float, clock=time.monotonic):
        self.limit, self.window, self.clock = limit, window, clock
        self._hits: dict[str, deque[float]] = {}
        self._lock = threading.Lock()

    def allow(self, key: str) -> bool:
        now = self.clock()
        with self._lock:
            q = self._hits.setdefault(key, deque())
            while q and now - q[0] >= self.window:
                q.popleft()
            if len(q) >= self.limit:
                return False
            q.append(now)
            if len(self._hits) > 10_000:  # drop stale keys
                for k in [k for k, v in self._hits.items() if not v or now - v[-1] >= self.window]:
                    del self._hits[k]
            return True


# ---- usernames & passwords -------------------------------------------------------------------------------------

USERNAME_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{2,29}$")
PASSWORD_MIN, PASSWORD_MAX = 8, 128
_SCRYPT = {"n": 2**14, "r": 8, "p": 1}  # ~16 MB, ~50 ms: fine for a small free instance


def normalize_username(raw: str) -> str | None:
    """Case-insensitive usernames: 3-30 of a-z 0-9 . _ - (starting with a letter or digit)."""
    u = (raw or "").strip().lower()
    return u if USERNAME_RE.match(u) else None


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    dk = hashlib.scrypt(password.encode(), salt=salt, dklen=32, **_SCRYPT)
    return "scrypt${n}${r}${p}$".format(**_SCRYPT) + base64.b64encode(salt).decode() + "$" + base64.b64encode(dk).decode()


def verify_password(password: str, stored: str | None) -> bool:
    """Constant work whether or not the user exists (pass stored=None for an unknown user)."""
    try:
        if stored:
            _, n, r, p, salt_b64, dk_b64 = stored.split("$")
            salt, want, params = base64.b64decode(salt_b64), base64.b64decode(dk_b64), {"n": int(n), "r": int(r), "p": int(p)}
        else:
            salt, want, params = b"\0" * 16, b"\0" * 32, _SCRYPT
        got = hashlib.scrypt(password.encode(), salt=salt, dklen=len(want), **params)
        return bool(stored) and hmac.compare_digest(got, want)
    except (ValueError, TypeError):
        return False
