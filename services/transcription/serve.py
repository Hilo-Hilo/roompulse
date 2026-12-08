import os
import sys
from urllib.parse import urlsplit

import uvicorn


def local_transcription_address() -> tuple[str, int]:
    """Use the same local endpoint as the browser, including its custom port."""
    try:
        endpoint = urlsplit(os.getenv("NEXT_PUBLIC_ROOMPULSE_TRANSCRIPTION_WS", ""))
        if endpoint.scheme == "ws" and endpoint.hostname in {"localhost", "127.0.0.1", "::1"}:
            host = "::1" if endpoint.hostname == "::1" else "127.0.0.1"
            return host, endpoint.port or 8765
    except ValueError:
        pass
    return "127.0.0.1", 8765


if __name__ == "__main__":
    host, port = local_transcription_address()
    uvicorn.main(args=["server:app", "--host", host, "--port", str(port), *sys.argv[1:]])
