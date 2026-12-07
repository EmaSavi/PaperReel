from pathlib import Path

import pytest

FIX = Path(__file__).parent / "fixtures"


@pytest.fixture
def fixture():
    def _read(name: str, binary=False):
        p = FIX / name
        return p.read_bytes() if binary else p.read_text(encoding="utf-8")
    return _read
