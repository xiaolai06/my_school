"""Export role-specific waiting clips through the Ubuntu gateway over SSH.

The credential is read on Ubuntu and never copied into this project.
Run with --inspect first; --generate creates project playback resources.
"""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import base64
import io
import wave

ROOT = Path(__file__).resolve().parents[1]
DEST = ROOT / 'apps/server/src/assets/waiting-voices'
PHRASES = {
    'transcribing': ['嗯，我在。', '嗯，听到了。', '好，稍等。'],
    'thinking': ['让我想想。', '我帮你看看。', '我理一理。'],
    'synthesizing': ['好，我来说。', '嗯，稍等。', '我想说清楚。'],
}
REMOTE = r'''
import base64, hashlib, json, pathlib, re, time, urllib.request, uuid
config = CONFIG
root = pathlib.Path('/home/robot/orulink-voices/orulink-asr')
token = (root / 'config/client-robot-backend.token').read_text().strip()
origin = 'http://127.0.0.1:8765'
def request(path, body=None, method=None, request_key=None):
    headers = {'Authorization': 'Bearer ' + token, 'Accept': 'application/json'}
    if request_key: headers['Idempotency-Key'] = request_key
    data = None if body is None else json.dumps(body).encode()
    if data is not None: headers['Content-Type'] = 'application/json'
    req = urllib.request.Request(origin + path, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=60) as reply:
        raw = reply.read(4*1024*1024 + 1)
        if len(raw) > 4*1024*1024: raise ValueError('Audio exceeds SDK budget')
        return raw, dict((k.lower(), v) for k, v in reply.headers.items())
def api(path, body=None, method=None, request_key=None):
    return json.loads(request(path, body, method, request_key)[0])
def emit(value):
    print(json.dumps(value, ensure_ascii=True), flush=True)
caps = api('/v1/capabilities')
voices = api('/v1/voices')
emit({'type':'inspection', 'health':api('/health'), 'capabilities':caps, 'voices':voices})
if config['generate']:
    if not caps['tts']['upstream_connected']: raise ValueError('TTS upstream unavailable')
    for voice in voices['voices']:
        vid = voice['voice_id']
        if not voice['available'] or not re.fullmatch('[A-Za-z0-9_-]{1,80}', vid): continue
        if config['roles'] and vid not in config['roles']: continue
        for speed in config['speeds']:
            for phase, phrases in config['phrases'].items():
                for index, text in enumerate(phrases):
                    task = str(uuid.uuid4())
                    body = {'voice_id':vid, 'text':text, 'sample_rate':24000, 'speed':speed,
                            'turn_id':str(uuid.uuid4())}
                    if caps['tts'].get('priorities'): body['purpose'] = 'waiting'
                    emit({'type':'progress','voiceId':vid,'speed':speed,'phase':phase,'index':index})
                    job = api('/v1/tts', body, request_key='project-waiting:' + task)
                    completed = False
                    try:
                        deadline = time.monotonic() + 240
                        while job['status'] in ('queued','running') and time.monotonic() < deadline:
                            time.sleep(.4)
                            job = api('/v1/tts/' + job['job_id'])
                        if job['status'] != 'completed': raise ValueError('TTS did not complete: ' + job['status'])
                        pcm, headers = request('/v1/tts/' + job['job_id'] + '/audio.pcm')
                        completed = True
                        if (headers.get('x-audio-sample-rate') != '24000' or
                            headers.get('x-audio-channels') != '1' or
                            headers.get('x-audio-encoding') != 'pcm_s16le' or
                            float(headers.get('x-audio-speed','0')) != speed or
                            hashlib.sha256(pcm).hexdigest() != headers.get('x-audio-sha256') or
                            not pcm or len(pcm) % 2): raise ValueError('Audio format/hash/speed mismatch')
                        emit({'type':'clip','voiceId':vid,'label':voice['label'],
                              'voiceRevision':voice.get('voice_revision'), 'speed':speed,
                              'phase':phase,'index':index,'text':text,'pcm':base64.b64encode(pcm).decode()})
                    finally:
                        if not completed: api('/v1/tts/' + job['job_id'], method='DELETE')
'''


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--host', default='robot@100.95.104.77')
    parser.add_argument('--inspect', action='store_true')
    parser.add_argument('--generate', action='store_true')
    parser.add_argument('--catalog-metadata', action='store_true', help='Save voice labels, revisions and source notes')
    parser.add_argument('--roles', nargs='*', default=[])
    parser.add_argument('--speeds', nargs='+', type=float, default=[1.0, 1.1, 1.2])
    args = parser.parse_args()
    if not args.inspect and not args.generate: parser.error('Choose --inspect or --generate')
    import re
    if not re.fullmatch(r'[A-Za-z0-9_.-]+@[A-Za-z0-9_.-]+',args.host): parser.error('Use user@host')
    if any(not .9 <= speed <= 1.3 for speed in args.speeds): parser.error('Speed must be 0.9–1.3')
    config = {'generate':args.generate, 'roles':args.roles, 'speeds':args.speeds, 'phrases':PHRASES}
    program = REMOTE.replace('CONFIG', repr(config), 1)
    process = subprocess.Popen(['ssh','-T','-o','BatchMode=yes','-o','ConnectTimeout=8',args.host,'python3','-'],
                               stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    process.stdin.write(program.encode('utf8'))
    process.stdin.close()
    manifest_file = DEST / 'catalog.json'
    catalog = json.loads(manifest_file.read_text(encoding='utf8')) if manifest_file.exists() else {'version':1,'clips':[]}
    count = 0
    for line in process.stdout:
        item = json.loads(line)
        if item['type'] != 'clip':
            if item['type']=='inspection' and (args.generate or args.catalog_metadata):
                DEST.mkdir(parents=True,exist_ok=True)
                (DEST/'voices.json').write_text(json.dumps(item['voices'],ensure_ascii=False,indent=2)+'\n',encoding='utf8')
            print(json.dumps(item, ensure_ascii=True), flush=True)
            continue
        pcm = base64.b64decode(item.pop('pcm'), validate=True)
        speed_key = str(round(item['speed'] * 100))
        relative = f"{item['voiceId']}/{speed_key}/{item['phase']}-{item['index']}.wav"
        output = io.BytesIO()
        with wave.open(output,'wb') as wav:
            wav.setnchannels(1); wav.setsampwidth(2); wav.setframerate(24000); wav.writeframes(pcm)
        data = output.getvalue()
        # Keep short acknowledgements; never truncate spoken words to meet a limit.
        if len(pcm) / 48000 > 3.0:
            print(json.dumps({'type':'skipped','voiceId':item['voiceId'],'speed':item['speed'],
                              'text':item['text'],'reason':'longer_than_3_seconds'},ensure_ascii=True),flush=True)
            continue
        target = DEST / relative
        target.parent.mkdir(parents=True,exist_ok=True)
        target.write_bytes(data)
        item.pop('type'); item.pop('index')
        item.update({'file':relative,'sha256':hashlib.sha256(data).hexdigest(),'durationMs':len(pcm)/48})
        catalog['clips'] = [clip for clip in catalog['clips'] if clip['file'] != relative] + [item]
        DEST.mkdir(parents=True,exist_ok=True)
        manifest_file.write_text(json.dumps(catalog,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
        count += 1
        print(json.dumps({'type':'saved','file':relative,'durationMs':item['durationMs']},ensure_ascii=True),flush=True)
    code = process.wait()
    if code:
        # Remote stack traces contain code locations, not credentials or request headers.
        sys.stderr.write(process.stderr.read().decode('utf8',errors='replace'))
        raise SystemExit(code)
    print(json.dumps({'saved':count,'catalog':str(manifest_file) if count else None}),flush=True)


if __name__ == '__main__':
    main()
