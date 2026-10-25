/** Check the consolidated README and retained attribution without starting services. */
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const documents = ['README.md', 'apps/server/src/assets/robot-music/licenses/ATTRIBUTION.md'];
const errors = [];
let localLinks = 0;
let anchorLinks = 0;

function inspect(relativeFile) {
  const file = path.join(root, relativeFile);
  if (!fs.existsSync(file)) {
    errors.push(`${relativeFile}: missing document`);
    return;
  }
  const source = fs.readFileSync(file, 'utf8');
  let fence = null;
  let language = '';
  let code = [];
  const prose = [];
  for (const line of source.split(/\r?\n/)) {
    const mark = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (mark && !fence) {
      fence = mark[1];
      language = mark[2].trim();
      code = [];
    } else if (mark && mark[1][0] === fence?.[0] && mark[1].length >= fence.length && !mark[2].trim()) {
      if (language === 'json') {
        try { JSON.parse(code.join('\n')); }
        catch { errors.push(`${relativeFile}: invalid JSON example`); }
      }
      fence = null;
    } else if (fence) code.push(line);
    else prose.push(line);
  }
  if (fence) errors.push(`${relativeFile}: unclosed code fence`);
  const text = prose.join('\n');
  const headings = new Set([...text.matchAll(/^#{1,6}\s+(.+)$/gm)].map(match =>
    match[1].trim().toLowerCase().replace(/[`*_~]/g, '').replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-')));
  for (const match of text.matchAll(/\[[^\]\n]*\]\(([^)\n]+)\)/g)) {
    const target = match[1].trim().replace(/^<|>$/g, '');
    if (/^(?:https?:|mailto:)/i.test(target)) continue;
    if (target.startsWith('#')) {
      anchorLinks++;
      if (!headings.has(decodeURIComponent(target.slice(1)))) errors.push(`${relativeFile}: missing anchor ${target}`);
      continue;
    }
    const [destination] = target.split('#');
    if (!destination) continue;
    localLinks++;
    const resolved = path.resolve(path.dirname(file), decodeURIComponent(destination));
    if (!fs.existsSync(resolved)) errors.push(`${relativeFile}: missing link ${destination}`);
  }
  if (relativeFile === 'README.md') {
    for (const heading of ['产品定位与核心功能', '各模块详细功能', '使用到的 SDK 能力', '快速启动', '语音识别与声音输出部署', '已知限制与运行注意事项']) {
      if (!text.includes(`## ${heading}`)) errors.push(`README.md: missing section ${heading}`);
    }
    if (/(?:\]\(|见\s*)(?:docs\/|RUN\.md)/.test(text)) errors.push('README.md: stale documentation reference');
  }
}

documents.forEach(inspect);
if (errors.length) {
  console.error(errors.join('\n'));
  process.exitCode = 1;
} else {
  console.log(JSON.stringify({ documents: documents.length, localLinks, anchorLinks, status: 'consolidated_documentation_consistent' }));
}
