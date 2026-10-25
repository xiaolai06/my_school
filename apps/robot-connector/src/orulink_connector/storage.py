"""Durable bridge spool and private artifacts. IDs never become arbitrary paths."""
from __future__ import annotations

import hashlib
import io
import json
import os
import re
import sqlite3
import threading
import wave
from functools import wraps
from pathlib import Path

from PIL import Image

from .protocol import canonical, expired, future, identifier, loads


def decode(value: str):
    try:
        return loads(value)
    except (ValueError, TypeError) as exc:
        raise RuntimeError('Corrupt private journal; refusing execution') from exc


def serialized(method):
    @wraps(method)
    def guarded(self, *args, **kwargs):
        with self.lock:
            return method(self, *args, **kwargs)
    return guarded


class Store:
    def __init__(self, root: Path, recover=True):
        self.lock = threading.RLock()
        self.root = root
        root.mkdir(parents=True, exist_ok=True)
        self.files = root / 'artifacts'
        self.files.mkdir(exist_ok=True)
        self.db = sqlite3.connect(root / 'bridge.sqlite', check_same_thread=False, timeout=5.0)
        self.db.execute('PRAGMA journal_mode=WAL')
        self.db.execute('PRAGMA synchronous=FULL')
        self.db.executescript('CREATE TABLE IF NOT EXISTS commands(id TEXT PRIMARY KEY, digest TEXT NOT NULL, dispatch TEXT NOT NULL, state TEXT NOT NULL, result TEXT); CREATE TABLE IF NOT EXISTS spool(id TEXT PRIMARY KEY, frame TEXT NOT NULL); CREATE TABLE IF NOT EXISTS artifacts(id TEXT PRIMARY KEY, metadata TEXT NOT NULL); CREATE TABLE IF NOT EXISTS command_versions(id TEXT PRIMARY KEY, version INTEGER NOT NULL DEFAULT 1); CREATE TABLE IF NOT EXISTS operations(id TEXT PRIMARY KEY, value TEXT NOT NULL, context TEXT NOT NULL);')
        self.db.execute('INSERT OR IGNORE INTO command_versions SELECT id, 1 FROM commands')
        self.db.execute('CREATE TABLE IF NOT EXISTS command_resource_releases(id TEXT PRIMARY KEY, proof TEXT NOT NULL)')
        if recover:
            self.db.execute("UPDATE commands SET state='unknown' WHERE state IN ('accepted','running')")
        self.db.commit()

    @serialized
    def spool(self, frame):
        existing = self.db.execute('SELECT frame FROM spool WHERE id=?', (frame['messageId'],)).fetchone()
        if existing:
            if canonical(decode(existing[0])) != canonical(frame):
                raise ValueError('Event ID reused with different content')
            return
        count = self.db.execute('SELECT COUNT(*) FROM spool').fetchone()[0]
        if count >= 10000:
            raise ValueError('Event spool is full; refusing further execution')
        self.db.execute('INSERT OR IGNORE INTO spool VALUES (?, ?)', (frame['messageId'], json.dumps(frame)))
        self.db.commit()

    @serialized
    def pending(self):
        return [decode(row[0]) for row in self.db.execute('SELECT frame FROM spool ORDER BY rowid LIMIT 50')]

    @serialized
    def ack(self, ids):
        self.db.executemany('DELETE FROM spool WHERE id=?', [(i,) for i in ids])
        self.db.commit()

    @serialized
    def claim(self, dispatch):
        text = json.dumps(dispatch, sort_keys=True, separators=(',', ':'))
        digest = hashlib.sha256(text.encode()).hexdigest()
        existing = self.db.execute('SELECT digest, state, result FROM commands WHERE id=?', (dispatch['commandId'],)).fetchone()
        if existing:
            if existing[0] != digest:
                raise ValueError('Command ID reused with different parameters')
            return False
        if self.db.execute('SELECT COUNT(*) FROM commands').fetchone()[0] >= 10000:
            raise ValueError('Command journal quota reached')
        self.db.execute('INSERT INTO commands VALUES (?, ?, ?, ?, NULL)', (dispatch['commandId'], digest, text, 'accepted'))
        self.db.execute('INSERT INTO command_versions VALUES (?, 1)', (dispatch['commandId'],))
        self.db.commit()
        return True

    @serialized
    def command(self, command_id):
        row = self.db.execute('SELECT dispatch, state, result FROM commands WHERE id=?', (command_id,)).fetchone()
        version = self.db.execute('SELECT version FROM command_versions WHERE id=?', (command_id,)).fetchone()
        return None if row is None else {'dispatch': decode(row[0]), 'state': row[1], 'result': decode(row[2]) if row[2] else None, 'version': version[0] if version else 1}

    @serialized
    def unresolved(self):
        return [self.command(row[0]) for row in self.db.execute(
            "SELECT id FROM commands WHERE state IN ('accepted','running','unknown') ORDER BY rowid").fetchall()]

    @serialized
    def resource_release(self, command_id):
        row = self.db.execute('SELECT proof FROM command_resource_releases WHERE id=?', (command_id,)).fetchone()
        return decode(row[0]) if row else None

    @serialized
    def release_resources(self, command_id, proof):
        # A release fact never changes the command's unknown execution outcome.
        self.db.execute('INSERT OR IGNORE INTO command_resource_releases VALUES (?, ?)',
                        (command_id, json.dumps(proof)))
        self.db.commit()

    @serialized
    def state(self, command_id, state, result=None):
        row = self.command(command_id)
        if row is None:
            raise ValueError('Unknown command')
        terminal = {'succeeded', 'failed', 'cancelled'}
        if row['state'] in terminal and state != row['state']:
            raise ValueError('Terminal command cannot regress')
        if row['state'] != 'accepted' and state == 'accepted':
            raise ValueError('Command cannot return to queue')
        value = result if result is not None else row['result']
        if row['state'] == state and row['result'] == value:
            return
        self.db.execute('UPDATE commands SET state=?, result=? WHERE id=?', (state, json.dumps(value) if value else None, command_id))
        self.db.execute('UPDATE command_versions SET version=version+1 WHERE id=?', (command_id,))
        self.db.commit()

    @serialized
    def operation(self, operation_id):
        row = self.db.execute('SELECT value, context FROM operations WHERE id=?', (operation_id,)).fetchone()
        return None if row is None else (decode(row[0]), decode(row[1]))

    @serialized
    def save_operation(self, value, context):
        if self.db.execute('SELECT COUNT(*) FROM operations').fetchone()[0] >= 1000 and not self.operation(value['id']):
            raise ValueError('Operation journal quota reached')
        self.db.execute('INSERT INTO operations VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET value=excluded.value, context=excluded.context', (value['id'], json.dumps(value), json.dumps(context)))
        self.db.commit()

    @serialized
    def collect_expired(self):
        removed = 0
        for aid, raw in self.db.execute('SELECT id, metadata FROM artifacts').fetchall():
            meta = decode(raw)
            if expired(meta['expiresAt']):
                path = self.files / aid
                if path.is_symlink() or path.resolve().parent != self.files.resolve():
                    raise ValueError('Unsafe artifact path')
                path.unlink(missing_ok=True)
                self.db.execute('DELETE FROM artifacts WHERE id=?', (aid,))
                removed += 1
        self.db.commit()
        return removed

    def close(self):
        with self.lock:
            self.db.close()

    @serialized
    def artifact(self, command_id: str, content: bytes, mime: str, *, playback=False):
        validate_media(content, mime, playback=playback)
        self.collect_expired()
        used = sum(decode(row[0])['sizeBytes'] for row in self.db.execute('SELECT metadata FROM artifacts'))
        if used + len(content) > 128 * 1024 * 1024:
            raise ValueError('Private media disk quota reached')
        if self.db.execute('SELECT COUNT(*) FROM artifacts').fetchone()[0] >= 500:
            raise ValueError('Artifact quota reached; clean expired files before capture')
        aid = identifier('artifact')
        metadata = {'artifactId': aid, 'commandId': command_id, 'mimeType': mime, 'sizeBytes': len(content), 'sha256': hashlib.sha256(content).hexdigest(), 'expiresAt': future(3600)}
        temporary = self.files / (aid + '.part')
        with temporary.open('xb') as output:
            output.write(content)
            output.flush()
            os.fsync(output.fileno())
        temporary.replace(self.files / aid)
        self.db.execute('INSERT INTO artifacts VALUES (?, ?)', (aid, json.dumps(metadata)))
        self.db.commit()
        return metadata

    @serialized
    def content(self, aid):
        if not isinstance(aid, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,96}', aid):
            raise ValueError('Invalid artifact ID')
        row = self.db.execute('SELECT metadata FROM artifacts WHERE id=?', (aid,)).fetchone()
        if not row:
            raise ValueError('Artifact not found')
        metadata = decode(row[0])
        path = self.files / aid
        if expired(metadata['expiresAt']) or path.is_symlink() or path.resolve().parent != self.files.resolve() or path.stat().st_size > 8388608:
            raise ValueError('Artifact unavailable')
        data = path.read_bytes()
        if len(data) != metadata['sizeBytes'] or hashlib.sha256(data).hexdigest() != metadata['sha256']:
            raise ValueError('Artifact integrity failure')
        return metadata, data


def validate_media(content: bytes, mime: str, *, playback=False):
    if not 0 < len(content) <= 8388608:
        raise ValueError('Invalid media size')
    if mime == 'image/jpeg':
        with Image.open(io.BytesIO(content)) as image:
            if image.format != 'JPEG' or image.width * image.height > 4_000_000:
                raise ValueError('Invalid JPEG or dimensions')
            image.verify()
    elif mime == 'audio/wav':
        with wave.open(io.BytesIO(content), 'rb') as recording:
            expected_rate = 24000 if playback else 16000
            maximum_frames = 4194304 // 2 if playback else 16000 * 10
            if recording.getcomptype() != 'NONE' or recording.getnchannels() != 1 or recording.getsampwidth() != 2 or recording.getframerate() != expected_rate or not 0 < recording.getnframes() <= maximum_frames:
                raise ValueError('Invalid bounded PCM WAV')
            data = recording.readframes(recording.getnframes())
            if len(data) != recording.getnframes() * 2:
                raise ValueError('Truncated PCM')
    elif mime == 'video/mp4':
        if len(content) < 16 or content[4:8] != b'ftyp':
            raise ValueError('Invalid MP4 header')
    else:
        raise ValueError('Unsupported media type')
