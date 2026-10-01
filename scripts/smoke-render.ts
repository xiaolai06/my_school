/**
 * 页面渲染冒烟测试（基于真实浏览器）。
 *
 * 为什么需要它：仅用 `curl` 检查 `/login` 返回 200 是**不够的** ——
 * 那只能证明 Vite 发出了 index.html 外壳。若 React 在渲染期崩溃
 * （空指针、hook 误用、组件抛错），HTTP 状态码依然是 200。
 *
 * 本脚本调用本机 Chrome 的 headless --dump-dom，拿**JS 执行之后**的真实 DOM，
 * 从而捕获渲染期崩溃（崩溃时 #root 会是空的）。
 *
 * 不引入 puppeteer / playwright：headless Chrome 已经足够，
 * 零依赖也能避免 CI 上的浏览器下载问题。
 *
 * 用法: npm run test:render
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BASE = process.env.WEB_BASE ?? 'http://127.0.0.1:5180';

/** 依次尝试常见的 Chrome/Edge 安装路径。 */
const BROWSERS = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];

function findBrowser(): string {
  const found = BROWSERS.find((p) => existsSync(p));
  if (!found) {
    console.error('未找到 Chrome / Edge，无法执行渲染测试。');
    process.exit(2);
  }
  return found;
}

interface Check {
  path: string;
  name: string;
  /** 必须出现在渲染后 DOM 中的文本 */
  text: string[];
  /** 必须出现的资源文件名 */
  assets: string[];
}

const CHECKS: Check[] = [
  {
    path: '/login',
    name: '登录页',
    text: ['欢迎登录', '学号 / 邮箱', '记住我', '忘记密码', '校园统一认证登录', '还没有账号'],
    assets: ['auth-campus.webp', 'robot-auth.webp'],
  },
  {
    path: '/register',
    name: '注册页',
    text: ['注册账号', '加入 ORULINK', '姓名', '学号', '邮箱', '手机号', '设置密码', '确认密码', '用户协议', '隐私政策'],
    assets: ['auth-campus.webp', 'robot-auth.webp'],
  },
  {
    path: '/reset-password',
    name: '找回密码页',
    text: ['重置密码', '验证身份后设置新密码', '验证码', '获取验证码', '新密码', '确认新密码', '返回登录'],
    assets: ['auth-campus.webp', 'robot-auth.webp'],
  },
  {
    path: '/no-such-page',
    name: '404 页',
    text: ['404', '这个页面走丢了', '返回登录'],
    assets: [],
  },
];

let passed = 0;
let failed = 0;

function renderDom(browser: string, path: string): string {
  // 独立临时 profile，避免与用户正在使用的浏览器实例冲突
  const profile = mkdtempSync(join(tmpdir(), 'orulink-smoke-'));
  try {
    return execFileSync(
      browser,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-sandbox',
        '--hide-scrollbars',
        '--disable-extensions',
        `--user-data-dir=${profile}`,
        // 给 JS 足够的执行时间，等到 React 完成挂载
        '--virtual-time-budget=8000',
        '--dump-dom',
        `${BASE}${path}`,
      ],
      { encoding: 'utf8', timeout: 60_000, maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] },
    );
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}

const browser = findBrowser();
console.log(`\nORULINK 页面渲染冒烟测试（真实浏览器）`);
console.log(`浏览器: ${browser}`);
console.log(`目标  : ${BASE}\n`);

for (const check of CHECKS) {
  try {
    const html = renderDom(browser, check.path);

    const rootIndex = html.indexOf('<div id="root">');
    const root = rootIndex >= 0 ? html.slice(rootIndex) : '';

    if (root.length < 1000) {
      throw new Error(`#root 为空（${root.length} 字节）—— React 未完成渲染`);
    }

    const missingText = check.text.filter((t) => !html.includes(t));
    const missingAssets = check.assets.filter((a) => !html.includes(a));
    if (missingText.length > 0 || missingAssets.length > 0) {
      throw new Error(
        `缺少 文本[${missingText.join(', ') || '无'}] 资源[${missingAssets.join(', ') || '无'}]`,
      );
    }

    passed += 1;
    console.log(`  \x1b[32m✓\x1b[0m ${check.name.padEnd(12)} ${check.path.padEnd(16)} 渲染成功 (${root.length} B)`);
  } catch (error) {
    failed += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${check.name.padEnd(12)} ${check.path.padEnd(16)} ${String(error).split('\n')[0]}`);
  }
}

console.log(`\n${'─'.repeat(52)}`);
console.log(`通过 ${passed} 项，失败 ${failed} 项`);
console.log('─'.repeat(52));
process.exit(failed === 0 ? 0 : 1);
