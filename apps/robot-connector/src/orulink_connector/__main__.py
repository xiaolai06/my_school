"""Loopback-only development entrypoint; uses the existing Conda environment."""

import uvicorn

from .config import Settings
from .main import create_app


def main() -> None:
    settings = Settings.from_environment()
    uvicorn.run(create_app(settings), host=settings.host, port=settings.port)


if __name__ == "__main__":
    main()
