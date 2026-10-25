/**
 * 构建后复制非 TypeScript 资源。
 *
 * tsc 只处理 .ts 文件，src/db/schema.sql 这类资源不会被带进 dist，
 * 导致编译产物启动时读不到建表脚本。这里显式补上。
 *
 * 只用 node:fs 的 cp，不引入 cpy / shx 等额外依赖。
 */
import { cp, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '..');

/** 需要从 src 复制到 dist 的资源清单。 */
const ASSETS = [['db/schema.sql', 'db/schema.sql'], ['db/robot.sql', 'db/robot.sql'], ['db/ledger.sql', 'db/ledger.sql'], ['db/journal.sql', 'db/journal.sql'], ['db/academics.sql', 'db/academics.sql'], ['db/organizations.sql', 'db/organizations.sql'], ['db/resources.sql', 'db/resources.sql']];

ASSETS.push(['db/calendar.sql', 'db/calendar.sql']);
ASSETS.push(['db/campus.sql', 'db/campus.sql']);
ASSETS.push(['db/assistant.sql', 'db/assistant.sql']);
ASSETS.push(['integrations/robot/system-speech.ps1', 'integrations/robot/system-speech.ps1']);
ASSETS.push(['integrations/robot/system-speech-resident.ps1', 'integrations/robot/system-speech-resident.ps1']);
ASSETS.push(['assets/waiting-voices-review', 'assets/waiting-voices-review']);
ASSETS.push(['assets/robot-music', 'assets/robot-music']);
for (const [from, to] of ASSETS) {
  const target = resolve(pkgRoot, 'dist', to);
  await mkdir(dirname(target), { recursive: true });
  await cp(resolve(pkgRoot, 'src', from), target, { recursive: true });
  console.log(`[copy-assets] ${from} → dist/${to}`);
}
