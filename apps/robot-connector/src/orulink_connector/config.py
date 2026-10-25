"""Loopback-only service configuration. No SDK or Runtime is started on import."""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlsplit


def loopback_url(value: str, scheme: str = 'http') -> str:
    parsed = urlsplit(value)
    if parsed.scheme != scheme or parsed.hostname not in {'127.0.0.1', '::1'} or parsed.username or parsed.password or parsed.query or parsed.fragment or parsed.path not in {'', '/'}:
        raise ValueError('Service URL must be a numeric loopback origin without credentials/path')
    return value.rstrip('/')


def data_root() -> Path:
    return Path(os.environ.get('LOCALAPPDATA', str(Path.home()))) / 'ORULINK' / 'robot-data'


@dataclass(frozen=True)
class Settings:
    host: str = '127.0.0.1'
    port: int = 8769
    token: str = field(default='', repr=False)
    backend_token: str = field(default='', repr=False)
    backend_url: str = 'http://127.0.0.1:3080'
    runtime_url: str = 'http://127.0.0.1:8767'
    connector_id: str = 'local-campus-connector'
    mode: str = 'real'
    root: Path = field(default_factory=data_root)
    robot_app_dir: Path = field(default_factory=lambda: Path(__file__).resolve().parents[3] / 'robot-app-managed')
    app_id: str = 'local.orulink.campus.worker'
    motion_center: tuple[int, int] | None = None

    def __post_init__(self):
        if self.host not in {'127.0.0.1', '::1'} or not 1 <= self.port <= 65535:
            raise ValueError('Connector must use a valid loopback listener')
        loopback_url(self.backend_url)
        loopback_url(self.runtime_url)
        if self.mode not in {'real', 'simulated'}:
            raise ValueError('Mode must be real or simulated')
        for value in [self.token, self.backend_token]:
            if value and len(value) < 32:
                raise ValueError('Service secrets must have at least 32 characters')
        if self.token and self.token == self.backend_token:
            raise ValueError('Service directions require different secrets')
        if self.motion_center is not None and (len(self.motion_center) != 2 or not all(type(value) is int and 15 <= value <= 165 for value in self.motion_center)):
            raise ValueError('Both calibrated motion centers must be integers in 15..165')

    @classmethod
    def from_environment(cls):
        try:
            port = int(os.environ.get('ORULINK_CONNECTOR_PORT', '8769'))
        except (ValueError, TypeError) as exc:
            raise ValueError('Invalid connector port') from exc
        pan = os.environ.get('ORULINK_MOTION_CENTER_PAN_DEG', '')
        tilt = os.environ.get('ORULINK_MOTION_CENTER_TILT_DEG', '')
        try:
            motion_center = (int(pan), int(tilt)) if pan or tilt else None
        except ValueError as exc:
            raise ValueError('Configure both verified motion centers as integers') from exc
        return cls(
            host=os.environ.get('ORULINK_CONNECTOR_HOST', '127.0.0.1'),
            port=port,
            token=os.environ.get('ORULINK_CONNECTOR_TOKEN', ''),
            backend_token=os.environ.get('ORULINK_ROBOT_INGRESS_TOKEN', ''),
            backend_url=os.environ.get('ORULINK_BACKEND_URL', 'http://127.0.0.1:3080'),
            runtime_url=os.environ.get('ORULINK_RUNTIME_URL', 'http://127.0.0.1:8767'),
            mode=os.environ.get('ORULINK_ROBOT_MODE', 'real'),
            root=Path(os.environ.get('ORULINK_ROBOT_DATA_DIR') or str(data_root())),
            motion_center=motion_center,
        )
