"""Prepare the pinned official Chinese KWS/VAD bundle; never opens hardware."""
from __future__ import annotations
import argparse
import hashlib
import json
import shutil
import tarfile
import urllib.request
from pathlib import Path
from .protocol import ROOT

ASSETS = {
    'kws.tar.bz2': (
        'https://github.com/k2-fsa/sherpa-onnx/releases/download/kws-models/'
        'sherpa-onnx-kws-zipformer-wenetspeech-3.3M-2024-01-01.tar.bz2',
        'b2f7c89690dc8ce4c6ed6afeab7cd800c36ad1421fb6b6302b4a4b194cf7f35f'),
    'silero_vad.onnx': (
        'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx',
        '9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6'),
}
MEMBERS = {
    'encoder': 'encoder-epoch-12-avg-2-chunk-16-left-64.onnx',
    'decoder': 'decoder-epoch-12-avg-2-chunk-16-left-64.onnx',
    'joiner': 'joiner-epoch-12-avg-2-chunk-16-left-64.onnx',
    'tokens': 'tokens.txt',
}


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def prepare(root):
    root = Path(root)
    for folder in (root, root / 'downloads', root / 'models'):
        if folder.is_symlink():
            raise ValueError('Model directories must not be symbolic links')
        folder.mkdir(parents=True, exist_ok=True)
    cache, models = root / 'downloads', root / 'models'
    manifest_path = models / 'manifest.json'
    if manifest_path.is_symlink():
        raise ValueError('Unsafe model manifest')
    # Publish the manifest only after every file is ready and verified.
    for name, (url, expected) in ASSETS.items():
        path = cache / name
        if path.is_symlink():
            raise ValueError('Unsafe cached model')
        if not path.is_file() or digest(path) != expected:
            partial = cache / (name + '.part')
            if partial.is_symlink():
                raise ValueError('Unsafe temporary model')
            request = urllib.request.Request(url, headers={'User-Agent': 'ORULINK-Voice-Prepare/1'})
            with urllib.request.urlopen(request, timeout=30) as response, partial.open('wb') as output:
                total = 0
                while chunk := response.read(1024 * 1024):
                    total += len(chunk)
                    if total > 70 * 1024 * 1024:
                        raise ValueError('Oversized model download')
                    output.write(chunk)
            if digest(partial) != expected:
                raise ValueError('Official asset has changed; review its version and hash before updating')
            partial.replace(path)
    files = {}
    prefix = 'sherpa-onnx-kws-zipformer-wenetspeech-3.3M-2024-01-01/'
    with tarfile.open(cache / 'kws.tar.bz2', 'r:bz2') as archive:
        for role, name in MEMBERS.items():
            member = archive.getmember(prefix + name)
            if not member.isfile() or not 0 < member.size <= 20 * 1024 * 1024:
                raise ValueError('Unexpected model archive entry')
            destination = models / name
            if destination.is_symlink():
                raise ValueError('Unsafe model output')
            with archive.extractfile(member) as source, destination.open('wb') as output:
                shutil.copyfileobj(source, output)
            files[role] = {'name': name, 'sha256': digest(destination)}
    destination = models / 'silero_vad.onnx'
    if destination.is_symlink():
        raise ValueError('Unsafe VAD output')
    shutil.copyfile(cache / destination.name, destination)
    files['vad'] = {'name': destination.name, 'sha256': digest(destination)}
    manifest = {
        'version': 1, 'tokensType': 'ppinyin',
        'license': 'Official sherpa-onnx KWS release (Wenetspeech 3.3M, 2024-01-01) '
                   'and Silero VAD asset; provenance recorded below. '
                   'Runtime license is Apache-2.0; Silero VAD upstream is MIT. '
                   'The KWS archive has no separate model LICENSE; this is a local development bundle.',
        'sources': [value[0] for value in ASSETS.values()], 'files': files,
    }
    temporary = models / 'manifest.part'
    if temporary.is_symlink():
        raise ValueError('Unsafe temporary manifest')
    temporary.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    temporary.replace(manifest_path)
    print('Prepared verified Chinese wake/VAD files. No microphone was opened.')
    print('Models: ' + str(models))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, default=ROOT / '.data/robot-voice')
    args = parser.parse_args()
    prepare(args.root)


if __name__ == '__main__':
    main()
