"""Install the pinned Windows/Python 3.11 wake runtime into project data only."""
from __future__ import annotations
import hashlib
import importlib.metadata
import json
import platform
import subprocess
import sys
import urllib.request
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1] / '.data/robot-voice'
PACKAGES = [('sherpa-onnx', '1.12.31'), ('sherpa-onnx-core', '1.12.31'),
            ('numpy', '1.26.4'), ('pypinyin', '0.55.0'), ('sentencepiece', '0.2.1')]


def main():
    if platform.system() != 'Windows' or sys.version_info[:2] != (3, 11) or sys.maxsize <= 2**32:
        raise SystemExit('Use the configured Windows x64 watcherobot Python 3.11 environment.')
    wheels, dependencies = ROOT / 'wheels', ROOT / 'python'
    for folder in (ROOT, wheels, dependencies):
        if folder.is_symlink():
            raise ValueError('Dependency directory must not be a symbolic link')
        folder.mkdir(parents=True, exist_ok=True)
    installed = {item.metadata['Name'].lower().replace('_', '-'): item.version
                 for item in importlib.metadata.distributions(path=[str(dependencies)])}
    if all(installed.get(name) == version for name, version in PACKAGES):
        print('Pinned project-local wake dependencies are already prepared.', flush=True)
        return
    selected = []
    for name, version in PACKAGES:
        with urllib.request.urlopen(f'https://pypi.org/pypi/{name}/{version}/json', timeout=30) as response:
            release = json.load(response)
        candidates = [item for item in release['urls'] if item['packagetype'] == 'bdist_wheel'
                      and item['filename'].endswith(('-cp311-cp311-win_amd64.whl', '-py3-none-win_amd64.whl', '-py3-none-any.whl', '-py2.py3-none-any.whl'))]
        if len(candidates) != 1:
            raise ValueError('Expected exactly one wheel for pinned dependency: ' + name)
        item = candidates[0]
        if urlsplit(item['url']).hostname != 'files.pythonhosted.org' or not 0 < item['size'] <= 200 * 1024 * 1024:
            raise ValueError('Unexpected official package asset')
        target = wheels / item['filename']
        if target.is_symlink():
            raise ValueError('Unsafe dependency output')
        valid = False
        if target.is_file():
            with target.open('rb') as source:
                valid = hashlib.file_digest(source, 'sha256').hexdigest() == item['digests']['sha256']
        if not valid:
            temporary = wheels / (item['filename'] + '.part')
            if temporary.is_symlink():
                raise ValueError('Unsafe temporary dependency')
            print('Downloading ' + name + ' ' + version, flush=True)
            with urllib.request.urlopen(item['url'], timeout=30) as source, temporary.open('wb') as output:
                digest, size = hashlib.sha256(), 0
                while chunk := source.read(1024 * 1024):
                    size += len(chunk)
                    if size > item['size']:
                        raise ValueError('Oversized dependency')
                    digest.update(chunk)
                    output.write(chunk)
            if size != item['size'] or digest.hexdigest() != item['digests']['sha256']:
                raise ValueError('Official dependency integrity check failed')
            temporary.replace(target)
        selected.append(str(target))
    # Exact local wheels: pip cannot resolve or download additional packages.
    subprocess.run([sys.executable, '-m', 'pip', 'install', '--no-index', '--no-deps',
                    '--disable-pip-version-check', '--target', str(dependencies), *selected],
                   check=True, timeout=180)
    print('Prepared project-local wake dependencies. No microphone was opened.', flush=True)


if __name__ == '__main__':
    main()
