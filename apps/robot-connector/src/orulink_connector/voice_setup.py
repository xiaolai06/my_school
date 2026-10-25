"""Build an integrity manifest for operator-provided KWS/VAD files. No downloads."""
from __future__ import annotations
import argparse
import hashlib
import json
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description='Prepare a local, rights-cleared voice model directory; never opens a microphone')
    parser.add_argument('directory', type=Path)
    parser.add_argument('--tokens-type', choices=('ppinyin', 'fpinyin', 'cjkchar'), required=True)
    parser.add_argument('--license', required=True, help='Record the actual model license/provenance, not the runtime license')
    for role in ('encoder', 'decoder', 'joiner', 'tokens', 'vad'):
        parser.add_argument('--' + role, required=True, help='Filename directly within directory')
    args = parser.parse_args()
    root = args.directory.resolve()
    if not root.is_dir() or not args.license.strip():
        parser.error('Directory and model license record are required')
    files = {}
    for role in ('encoder', 'decoder', 'joiner', 'tokens', 'vad'):
        name = getattr(args, role)
        target = root / name
        if target.is_symlink() or target.resolve().parent != root or not target.is_file() or target.stat().st_size > 256 * 1024 * 1024:
            parser.error('All five model files must exist directly inside directory')
        with target.open('rb') as source:
            digest = hashlib.file_digest(source, 'sha256').hexdigest()
        files[role] = {'name': name, 'sha256': digest}
    output = root / 'manifest.json'
    if output.exists():
        parser.error('manifest.json already exists; review it before replacing')
    with output.open('x', encoding='utf-8') as destination:
        json.dump({'version': 1, 'tokensType': args.tokens_type, 'license': args.license, 'files': files}, destination, ensure_ascii=False, indent=2)
        destination.write('\n')
    print('Created voice model integrity manifest. Configure ORULINK_VOICE_MODEL_DIR and restart the managed application.')
