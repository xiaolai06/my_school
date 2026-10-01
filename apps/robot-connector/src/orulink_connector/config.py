"""Validated local configuration without starting or importing the SDK."""

from dataclasses import dataclass, field
import os
from pathlib import Path


@dataclass(frozen=True)
class Settings:
    host: str = "127.0.0.1"
    port: int = 8769
    token: str = field(default="", repr=False)
    robot_app_dir: Path = field(
        default_factory=lambda: Path(__file__).resolve().parents[4] / "apps" / "robot-app"
    )

    def __post_init__(self) -> None:
        if self.host not in {"127.0.0.1", "::1"}:
            raise ValueError("Connector host must be a loopback address")
        if not 1 <= self.port <= 65535:
            raise ValueError("Connector port must be between 1 and 65535")
        if self.token and len(self.token) < 32:
            raise ValueError("ORULINK_CONNECTOR_TOKEN must have at least 32 characters")

    @classmethod
    def from_environment(cls) -> "Settings":
        return cls(
            host=os.environ.get("ORULINK_CONNECTOR_HOST", "127.0.0.1").strip(),
            port=int(os.environ.get("ORULINK_CONNECTOR_PORT", "8769")),
            token=os.environ.get("ORULINK_CONNECTOR_TOKEN", "").strip(),
        )
