"""Optional waiting feedback budgets; SDK audio limits remain unchanged."""
WAITING_CUE_MAX_BYTES = 192044  # 4 seconds, 24 kHz mono PCM16 WAV.
WAITING_PHASE_DELAY = {'transcribing': 0.75, 'thinking': 1.5, 'synthesizing': 2.0}
WAITING_CUE_COOLDOWN = 10.0  # Measured from confirmed playback end/stop.
WAITING_CUE_ROUND_LIMIT = 1


def cue_due(phase, phase_since, now, attempts, last_finished, last_attempt):
    return (phase in WAITING_PHASE_DELAY and attempts < WAITING_CUE_ROUND_LIMIT
            and now - phase_since >= WAITING_PHASE_DELAY[phase]
            and now - last_attempt >= 1.0
            and (last_finished is None or now - last_finished >= WAITING_CUE_COOLDOWN))
