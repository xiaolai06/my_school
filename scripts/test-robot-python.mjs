import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const python = process.env.ORULINK_PYTHON ?? (process.platform === 'win32' ? 'C:/Users/win11/anaconda3/envs/watcherobot/python.exe' : 'python3');
const result = spawnSync(python, ['-m', 'unittest', 'discover', '-s', 'apps/robot-connector/tests', '-v'], {
  cwd: root, stdio: 'inherit', env: { ...process.env, PYTHONPATH: resolve(root, 'apps/robot-connector/src') },
});
if (result.error) throw result.error;
process.exit(result.status ?? 1);
