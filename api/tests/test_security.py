from app.security import (RateLimiter, decrypt_code, encrypt_code, hash_value, new_invite_code, new_login_code,
                          normalize_code, normalize_invite, normalize_login)


def test_normalise_variants():
    assert normalize_code("ab-cd ef") == "ABCDEF"
    assert normalize_code("o0Il1") == "00111"
    assert normalize_login("abcd-efgh-jkmn-pqrs") == "ABCDEFGHJKMNPQRS"
    assert normalize_login("  abcd efgh jkmn pqrs ") == "ABCDEFGHJKMNPQRS"
    assert normalize_login("short") is None


def test_invite_normalisation_with_and_without_prefix():
    assert normalize_invite("pr-abcd-efgh") == "ABCDEFGH"
    assert normalize_invite("ABCD EFGH") == "ABCDEFGH"
    assert normalize_invite("PR-ABCD") is None


def test_generated_codes_roundtrip():
    inv, login = new_invite_code(), new_login_code()
    assert normalize_invite(inv) is not None and inv.startswith("PR-") and len(inv) == 12
    assert normalize_login(login) is not None and len(login) == 19


def test_hash_and_encryption():
    assert hash_value("s", "login", "X") == hash_value("s", "login", "X")
    assert hash_value("s", "login", "X") != hash_value("s", "token", "X")
    assert hash_value("s", "login", "X") != hash_value("t", "login", "X")
    blob = encrypt_code("s", "ABCD-EFGH")
    assert decrypt_code("s", blob) == "ABCD-EFGH"
    assert decrypt_code("other", blob) is None


def test_rate_limiter_window():
    t = [0.0]
    rl = RateLimiter(2, 60, clock=lambda: t[0])
    assert rl.allow("a") and rl.allow("a") and not rl.allow("a")
    assert rl.allow("b")
    t[0] = 61
    assert rl.allow("a")
