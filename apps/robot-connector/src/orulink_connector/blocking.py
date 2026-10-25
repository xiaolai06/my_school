"""Bounded await for a daemon SDK thread; timeout is NOT hardware cancellation."""
from __future__ import annotations

import asyncio
import threading
import queue
from contextlib import suppress


async def call_blocking(function, *args, timeout=3.0):
    loop = asyncio.get_running_loop()
    completed = loop.create_future()

    def deliver(value, failure):
        if completed.done():
            return
        if failure is not None:
            completed.set_exception(failure)
        else:
            completed.set_result(value)

    def run():
        try:
            value, failure = function(*args), None
        except Exception as exc:
            value, failure = None, exc
        # Runtime owns final process termination; never retry the action.
        with suppress(RuntimeError):
            loop.call_soon_threadsafe(deliver, value, failure)

    threading.Thread(target=run, daemon=True, name='orulink-sdk').start()
    try:
        return await asyncio.wait_for(asyncio.shield(completed), timeout)
    finally:
        # Observe late exceptions after timeout/cancel without pretending we stopped SDK.
        def observe(result):
            if not result.cancelled():
                result.exception()
        completed.add_done_callback(observe)


class DaemonExecutor:
    """One reusable lane. Pending work remains visible after an await times out.

    Unlike an asyncio task, a running Python/SDK call cannot be cancelled. The
    worker uses `pending` as evidence that resource cleanup is still uncertain.
    """
    def __init__(self, name):
        self.queue = queue.Queue()
        self.lock = threading.Lock()
        self._pending = 0
        self.closed = False
        threading.Thread(target=self._run, daemon=True, name=name).start()

    @property
    def pending(self):
        with self.lock:
            return self._pending

    def _run(self):
        while True:
            item = self.queue.get()
            if item is None:
                return
            loop, completed, function, args = item
            try:
                value, failure = function(*args), None
            except Exception as exc:
                value, failure = None, exc
            finally:
                with self.lock:
                    self._pending -= 1

            def deliver(result=value, error=failure, future=completed):
                if not future.done():
                    if error is not None:
                        future.set_exception(error)
                    else:
                        future.set_result(result)
            with suppress(RuntimeError):
                loop.call_soon_threadsafe(deliver)

    async def call(self, function, *args, timeout=3):
        loop = asyncio.get_running_loop()
        completed = loop.create_future()
        with self.lock:
            if self.closed:
                raise RuntimeError('Executor closed')
            self._pending += 1
            self.queue.put((loop, completed, function, args))
        completed.add_done_callback(lambda result: result.exception() if not result.cancelled() else None)
        return await asyncio.wait_for(asyncio.shield(completed), timeout)

    def close(self):
        with self.lock:
            if not self.closed:
                self.closed = True
                self.queue.put(None)
