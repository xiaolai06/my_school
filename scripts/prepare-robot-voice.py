"""Prepare the local Chinese wake runtime; no SDK, microphone or Agent call."""
from __future__ import annotations
import runpy
import sys
from pathlib import Path


def main():
    project = Path(__file__).resolve().parents[1]
    # This installer writes only under this project's ignored .data directory.
    runpy.run_path(str(project / 'scripts/prepare-robot-voice-dependencies.py'), run_name='__main__')
    sys.path.insert(0, str(project / 'apps/robot-connector/src'))
    from orulink_connector.voice_prepare import prepare
    from orulink_connector.voice_models import VoiceModels
    prepare(project / '.data/robot-voice')
    models = VoiceModels(None)
    if not models.load():
        raise RuntimeError(models.message)
    print(models.message)
    print('Preparation completed. Open listening yourself in the web page.')


if __name__ == '__main__':
    main()
