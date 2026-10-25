"""Independent expression and motion loops, sharing one voice authority."""
from __future__ import annotations

import asyncio
import time

from .adapters import ActionCancelled, ActionFailed

ACTIVE_PHASES = {'thinking', 'synthesizing', 'speaking'}


async def pause(stop, seconds=0.15):
    try:
        await asyncio.wait_for(stop.wait(), seconds)
    except TimeoutError:
        pass


async def expressions(voice, current, stop):
    varied = current['settings']['expressionStyle'] == 'varied'
    last, variant, next_variant = None, 0, 0.0
    requested, requested_at = None, 0.0
    while not stop.is_set():
        voice.check(current)
        phase = voice.phase
        preset = ('speaking' if phase == 'speaking'
                  else phase if phase in {'transcribing', 'thinking', 'synthesizing'}
                  else 'listening' if phase in {'listening', 'followup'} else 'standby')
        now = time.monotonic()
        if preset != requested:
            requested, requested_at = preset, now
            variant, next_variant = 0, now + 4.0
        # Short transitional phases must not restart the display's transition.
        if preset not in {'listening', 'standby'} and now - requested_at < 0.2:
            await pause(stop)
            continue
        if now >= next_variant:
            variant += 1
            next_variant = now + 4.0
        selection = (preset, variant % 6 if varied else 0)
        if selection != last and await voice.expression(*selection):
            last = selection
            print('VOICE_FEEDBACK expression_confirmed: preset=' + preset + ', variant=' + str(selection[1]), flush=True)
        await pause(stop)


async def motions(voice, current, stop):
    enabled = current['settings']['interaction'] == 'natural'
    horizontal, vertical = {'gentle': (8, 5), 'normal': (18, 10), 'wide': (28, 16)}[current['settings']['motionAmplitude']]
    movement_ms = {'gentle': 650, 'normal': 1000, 'wide': 1400}[current['settings']['motionAmplitude']]
    poses = ((0, -vertical), (-horizontal, 0), (0, 0), (horizontal, 0))
    step, last_phase, next_motion = 0, None, float('inf')
    last_finished = float('-inf')
    while not stop.is_set():
        voice.check(current)
        phase = voice.phase
        if phase != last_phase:
            last_phase = phase
            print('VOICE_FEEDBACK stage: phase=' + phase, flush=True)
            if phase not in ACTIVE_PHASES:
                next_motion = float('inf')
            else:
                next_motion = max(time.monotonic() + 0.4, last_finished + 1.5)
        if (enabled and not voice.microphone_open
                and phase in ACTIVE_PHASES and time.monotonic() >= next_motion):
            pose = (-horizontal, 0) if phase == 'thinking' else (horizontal, 0) if phase == 'synthesizing' else poses[step % len(poses)]
            try:
                executed = await voice.hardware(voice.adapter.voice_motion_step, *pose,
                                               current['expiresAt'], movement_ms, timeout=6, executor=voice.motion)
                if executed:
                    step += 1
                    last_finished = time.monotonic()
                    print('VOICE_FEEDBACK motion_completed: phase=' + phase + ', panOffset=' + str(pose[0]) + ', tiltOffset=' + str(pose[1]), flush=True)
                else:
                    enabled = False
                    print('VOICE_FEEDBACK motion_skipped: capability, center or lease unavailable; expressions continue', flush=True)
            except ActionFailed:
                enabled = False
                print('VOICE_FEEDBACK motion_disabled: confirmed failure; voice continues', flush=True)
            # One meaningful turn per processing stage; spoken answers may gently move again.
            next_motion = time.monotonic() + 4.0 if voice.phase == 'speaking' else float('inf')
        await pause(stop)


async def accompany(voice, current, stop):
    async def supervised(function):
        try:
            await function(voice, current, stop)
        except ActionCancelled:
            stop.set()
        except asyncio.CancelledError:
            raise
        except Exception:
            voice.adapter.poisoned = True
            voice.failure = '表情或陪伴动作结果未确认，已停止本轮语音，请检查设备'
            stop.set()

    await asyncio.gather(supervised(expressions), supervised(motions))
