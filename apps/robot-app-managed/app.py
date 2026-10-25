"""Runtime-managed entrypoint; no automatic movement, recording or capture."""
from __future__ import annotations

import asyncio
import os
import sys
from importlib import import_module
from pathlib import Path

# Keep project code in the repository, never copy it into site-packages.
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'robot-connector' / 'src'))
# Runtime does not guarantee terminal PYTHONPATH inheritance. Resolve these
# fixed project modules only after installing the repository source path.
# Names are constants, never supplied by a browser or a model.
data_root = import_module('orulink_connector.config').data_root
decode = import_module('orulink_connector.storage').decode
worker_module = import_module('orulink_connector.worker')


async def main():
    bootstrap_path = Path(os.environ.get('ORULINK_WORKER_BOOTSTRAP') or str(data_root() / 'worker-bootstrap.json'))
    bootstrap = decode(bootstrap_path.read_text(encoding='utf-8'))
    if bootstrap.get('mode') != 'real' or bootstrap.get('appId') != 'local.orulink.campus.worker':
        raise RuntimeError('Real SDK worker requires a real-mode bootstrap for this application')
    worker_module.sdk_baseline()
    from watcherobot.application import ApplicationContext
    async with ApplicationContext.from_environment() as app:
        if app.app_id != bootstrap['appId']:
            raise RuntimeError('Official Runtime app identity does not match bootstrap')
        await worker_module.Worker(bootstrap, worker_module.SDKAdapter(app.robot, bootstrap.get('motionCenter')), app).run()


if __name__ == '__main__':
    asyncio.run(main())
