"""Persist confirmed servo centers for the current Runtime device connection."""
from __future__ import annotations
import hashlib
from .protocol import loads, canonical, utc


def target_identity(runtime):
    request_id = getattr(runtime, 'device', {}).get('request_id')
    identity = getattr(runtime, 'runtime_identity', None)
    if not request_id or not identity:
        return None
    return hashlib.sha256(canonical([identity, request_id]).encode()).hexdigest()


def read_centers(root, target, environment=None):
    version = 0
    try:
        path = root / 'motion-centers.json'
        if path.is_symlink() or path.stat().st_size > 4096:
            raise ValueError('Unsafe motion settings')
        value = loads(path.read_text(encoding='utf-8'))
        version = value['version']
        if type(version) is not int or version < 1:
            raise ValueError('Invalid version')
        centers = (value['panCenter'], value['tiltCenter'])
        if value['target'] == target and target and all(type(v) is int and 15 <= v <= 165 for v in centers):
            return centers, version, 'saved'
    except (OSError, ValueError, KeyError, TypeError):
        version = 0
    return (tuple(environment), version, 'environment') if environment else (None, version, 'missing')


def save_centers(root, target, version, pan, tilt):
    if not target or type(version) is not int or not all(type(v) is int and 15 <= v <= 165 for v in (pan, tilt)):
        raise ValueError('Invalid calibrated target')
    path, temporary = root / 'motion-centers.json', root / 'motion-centers.part'
    if path.is_symlink() or temporary.is_symlink():
        raise ValueError('Unsafe motion settings path')
    value = {'target':target,'version':version+1,'panCenter':pan,'tiltCenter':tilt,'updatedAt':utc()}
    temporary.write_text(canonical(value), encoding='utf-8')
    temporary.replace(path)
    return value
