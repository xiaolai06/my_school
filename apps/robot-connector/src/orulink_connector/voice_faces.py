"""Procedural faces using only the installed expression.runtime.v3 contract."""


def voice_face(phase, variant=0):
    base = ('standby' if phase in {'listening', 'transcribing', 'synthesizing'} else phase)
    face = dict(style='watcher', gaze_x=0, gaze_y=0, tag='none', accessory='none',
                openness=1, left_openness=1, right_openness=1, spacing=1,
                scale=1, scale_x=1, scale_y=1, roundness=0.75, stroke=1,
                tilt_deg=0, left_tilt_deg=0, right_tilt_deg=0, auto_blink=True,
                blink_interval_ms=3000, blink_duration_ms=180,
                color='#83C7FF', transition_ms=360,
                # These are absolute mask coordinates, not offsets. Zero on
                # both lids closes the visible gap; reset outside the eye.
                left_upper_lid_y=-80, right_upper_lid_y=-80,
                left_lower_lid_y=80, right_lower_lid_y=80,
                left_upper_lid_rotation_deg=0, right_upper_lid_rotation_deg=0,
                left_lower_lid_rotation_deg=0, right_lower_lid_rotation_deg=0)
    if phase == 'listening':
        face.update(style='watcher_open', left_openness=1.1, right_openness=1.1, color='#73DBCC')
    elif phase == 'transcribing':
        face.update(style='watcher_open', tag='question', gaze_y=-0.12, color='#73DBCC')
    elif phase == 'thinking':
        face.update(style='watcher_focus', tag='thinking', left_openness=0.8,
                    right_openness=0.8, color='#B9ACFF')
    elif phase == 'synthesizing':
        face.update(style='watcher_compact', left_openness=0.9, right_openness=0.9, color='#FFD18A')
    elif phase == 'speaking':
        face.update(style='watcher_pulse')
    index = variant % 6
    if index:
        face.update(gaze_x=(0, -0.32, 0.28, 0, -0.18, 0.18)[index],
                    blink_interval_ms=2600 + index * 350)
        if phase == 'speaking':
            face.update((
                {},
                dict(style='watcher_open', color='#73DBCC', left_openness=1.15, right_openness=1.15),
                dict(style='watcher_compact', color='#FFD18A', left_openness=0.75, right_openness=0.75),
                dict(style='watcher_pulse', color='#B9ACFF', left_tilt_deg=-8, right_tilt_deg=8),
                dict(style='watcher_open', color='#73DBCC', scale_x=1.15, roundness=1),
                dict(style='watcher', color='#83C7FF', left_openness=0.55, right_openness=1.05),
            )[index])
        elif phase == 'thinking':
            face.update(gaze_y=-0.2 if index % 2 else 0.1,
                        left_openness=0.65 if index % 2 else 0.9,
                        right_openness=0.9 if index % 2 else 0.65)
        elif phase in {'listening', 'transcribing', 'synthesizing', 'standby'}:
            face.update(left_openness=0.85 if index % 2 else 1.1,
                        right_openness=1.1 if index % 2 else 0.85)
    return base, face
