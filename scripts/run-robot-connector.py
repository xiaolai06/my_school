"""Start the loopback connector with the project's existing, whitelisted settings."""
from __future__ import annotations
import os
import sys
from pathlib import Path

PROJECT = Path(__file__).resolve().parents[1]
ALLOWED = {
    'ORULINK_CONNECTOR_TOKEN', 'ORULINK_ROBOT_INGRESS_TOKEN',
    'ORULINK_BACKEND_URL', 'ORULINK_RUNTIME_URL', 'ORULINK_CONNECTOR_HOST',
    'ORULINK_CONNECTOR_PORT', 'ORULINK_ROBOT_MODE', 'ORULINK_ROBOT_DATA_DIR',
    'ORULINK_MOTION_CENTER_PAN_DEG', 'ORULINK_MOTION_CENTER_TILT_DEG', 'ORULINK_VOICE_MODEL_DIR',
}


def main():
    config = PROJECT / '.env'
    if config.is_file():
        if config.stat().st_size > 1024 * 1024:
            raise ValueError('Oversized project configuration')
        for raw in config.read_text(encoding='utf-8-sig').splitlines():
            if '=' not in raw or raw.lstrip().startswith('#'):
                continue
            name, value = raw.split('=', 1)
            name, value = name.strip(), value.strip()
            if name not in ALLOWED:
                continue
            if len(value) >= 2 and value[0] == value[-1] and value[0] in ('"', "'"):
                value = value[1:-1]
            # An explicitly set process value has priority over the project file.
            os.environ.setdefault(name, value)
    sys.path.insert(0, str(PROJECT / 'apps/robot-connector/src'))
    from orulink_connector.__main__ import main as start
    start()


if __name__ == '__main__':
    main()
