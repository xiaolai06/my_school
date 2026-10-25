"""Explicit simulator for integration testing. Never imports watcherobot."""
from __future__ import annotations

import argparse
import asyncio
from pathlib import Path

from .storage import decode
from .worker import SimulatedAdapter, Worker


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--bootstrap', required=True, type=Path)
    args = parser.parse_args()
    bootstrap = decode(args.bootstrap.read_text(encoding='utf-8'))
    if bootstrap.get('mode') != 'simulated':
        raise RuntimeError('Simulator requires an explicitly simulated bridge')
    asyncio.run(Worker(bootstrap, SimulatedAdapter()).run())


if __name__ == '__main__':
    main()
