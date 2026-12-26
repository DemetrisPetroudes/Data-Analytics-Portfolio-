"""Shared setup: run against the committed snapshot, never the network."""
import os
import socket
import subprocess
import sys
import time
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
os.environ.update(DATA_MODE="cached", FRONTIER_NO_REFRESH="1", CACHE_DIR=str(ROOT / "tests" / "_no_cache"))


@pytest.fixture(scope="session")
def base_url():
    """Start the real server on a free port for the browser tests."""
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    server = subprocess.Popen([sys.executable, "-m", "uvicorn", "app:app", "--port", str(port),
                               "--log-level", "warning"], cwd=ROOT)
    for _ in range(120):
        with socket.socket() as s:
            if s.connect_ex(("127.0.0.1", port)) == 0:
                break
        time.sleep(0.25)
    yield f"http://127.0.0.1:{port}"
    server.terminate()
    server.wait()
