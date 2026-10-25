"""Read-only launch preflight. Never connects to hardware or starts Runtime."""
from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

root = Path(__file__).resolve().parents[1]
if not (3, 11) <= sys.version_info[:2] < (3, 13):
    raise SystemExit("Robot Python requires version 3.11 or 3.12.")
missing = [name for name in ("fastapi", "uvicorn", "httpx", "websockets", "PIL")
           if importlib.util.find_spec(name) is None]
if missing:
    raise SystemExit("Missing connector dependencies: " + ", ".join(missing))
if "--real" in sys.argv:
    sys.path.insert(0, str(root / "apps/robot-connector/src"))
    from orulink_connector.adapters import sdk_baseline
    sdk_baseline()
print("Robot Python environment OK.")
