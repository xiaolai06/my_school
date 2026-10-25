/**
 * 登录后工作台与各模块页面的真实浏览器 UI 回归测试（Windows Chrome / Edge，零外部依赖）。
 * 先启动 npm run dev:web，再运行 npm run test:dashboard-ui；WEB_BASE 可指定地址。
 * 使用隔离 profile 和模拟会话，只验证布局与交互，不改动业务数据。
 * 服务检查 / 浏览器命令最多等待 5 秒，测试总时限 60 秒，退出时清理自建进程树。
 * 截图与检查报告输出到 tmp/validation/dashboard-ui/。
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// 所有 *_MS 都是毫秒；调用执行工具时 timeout 的单位则是秒。
const TOTAL_TIMEOUT_MS = 60_000;
const STEP_TIMEOUT_MS = 5_000;
const browser = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].find(existsSync);
assert.ok(browser, '需要本机 Chrome 或 Edge');
const base = (process.env.WEB_BASE ?? 'http://127.0.0.1:5180').replace(/\/$/, '');
console.log(`检查前端服务：${base}（最多 5 秒）`);
try {
  const response = await fetch(`${base}/app`, { signal: AbortSignal.timeout(STEP_TIMEOUT_MS) });
  assert.ok(response.ok, `HTTP ${response.status}`);
  await response.body?.cancel();
} catch (error) {
  console.error(`前端服务不可用，请先运行 npm run dev:web。${error.message}`);
  process.exit(1);
}
const startedAt = Date.now();
const output = resolve('tmp/validation/dashboard-ui');
mkdirSync(output, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), 'orulink-dashboard-ui-'));
const child = spawn(browser, ['--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let socket;
let nextId = 0;
const pending = new Map();
const exceptions = [];
const report = [];
const check = (label, test) => { assert.ok(test, label); report.push(label); console.log(`PASS ${label}`); };
const personalGreeting = value => /^(上午好|下午好|晚上好|夜深了)，林同学$/.test(value);
const clockDistance = (actual, expected) => {
  const seconds = value => value.split(':').reduce((total, part) => total * 60 + Number(part), 0);
  const distance = Math.abs(seconds(actual) - seconds(expected));
  return Math.min(distance, 86400 - distance);
};
const contrastRatio = (foreground, background = 'rgb(255, 255, 255)') => {
  const luminance = color => {
    const channels = color.match(/[\d.]+/g)?.slice(0, 3).map(Number);
    assert.equal(channels?.length, 3, `Unsupported CSS color: ${color}`);
    const linear = channels.map(channel => {
      const value = channel / 255;
      return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
    });
    return linear[0] * .2126 + linear[1] * .7152 + linear[2] * .0722;
  };
  const first = luminance(foreground), second = luminance(background);
  return (Math.max(first, second) + .05) / (Math.min(first, second) + .05);
};
const nonOverlapping = boxes => boxes.every((first, index) => boxes.slice(index + 1).every(second =>
  first.x + first.width <= second.x || second.x + second.width <= first.x ||
  first.y + first.height <= second.y || second.y + second.height <= first.y
));
let phase = '启动浏览器';
const stopBrowser = () => {
  if (!child.pid || child.exitCode !== null) return;
  try {
    // 仅关闭此测试启动的进程树，避免遗留 renderer / crashpad 进程。
    execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { timeout: 5_000, stdio: 'ignore', windowsHide: true });
  } catch { child.kill(); }
};
const watchdog = setTimeout(() => {
  console.error(`FAIL 总时限 60 秒已到；当前步骤：${phase}`);
  stopBrowser();
  process.exit(1);
}, TOTAL_TIMEOUT_MS);
console.log('Dashboard UI: 测试总时限 60 秒，浏览器命令时限 5 秒；使用隔离的模拟登录，不操作业务数据。');

try {
  const activePort = join(profile, 'DevToolsActivePort');
  for (let n = 0; n < 50 && !existsSync(activePort); n++) await sleep(100);
  assert.ok(existsSync(activePort), 'Chrome debugger started');
  const port = readFileSync(activePort, 'utf8').split('\n')[0].trim();
  phase = '连接浏览器调试接口';
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(STEP_TIMEOUT_MS) })).json();
  const target = targets.find((target) => target.type === 'page');
  assert.ok(target, '浏览器页面调试目标存在');
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('浏览器 WebSocket 连接超时')), STEP_TIMEOUT_MS);
    socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
    socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('浏览器 WebSocket 连接失败')); }, { once: true });
  });
  const rejectPending = () => {
    for (const task of pending.values()) { clearTimeout(task.timer); task.reject(new Error('浏览器连接已关闭')); }
    pending.clear();
  };
  socket.addEventListener('close', rejectPending);
  socket.addEventListener('error', rejectPending);
  console.log('浏览器已连接，开始渲染与交互检查。');
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const task = pending.get(message.id);
      pending.delete(message.id);
      if (task) clearTimeout(task.timer);
      if (message.error) task?.reject(new Error(JSON.stringify(message.error)));
      else task?.resolve(message.result);
    } else if (message.method === 'Runtime.exceptionThrown') exceptions.push(message.params.exceptionDetails);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    phase = method;
    const id = ++nextId;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${method} 超过 5 秒未返回`)); }, STEP_TIMEOUT_MS);
    pending.set(id, { resolve, reject, timer });
    try { socket.send(JSON.stringify({ id, method, params })); }
    catch (error) { clearTimeout(timer); pending.delete(id); reject(error); }
  });
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  const ready = async (selector = '#dashboard-title') => {
    for (let n = 0; n < 100; n++) {
      if (await evaluate(`!!document.querySelector(${JSON.stringify(selector)})`)) {
        // 只等待当前可见、已请求的图片。关闭抽屉里的 lazy 图片不会加载，不能等待它们。
        await evaluate(`Promise.race([
          Promise.all([...document.images].filter(img => img.complete || (img.checkVisibility() && img.getBoundingClientRect().top < innerHeight)).map(img => img.decode().catch(() => {}))),
          new Promise(resolve => setTimeout(resolve, 2000))
        ])`);
        await sleep(400);
        return;
      }
      await sleep(100);
    }
    throw new Error(`Page did not render (${selector}): ${await evaluate('document.body.innerText')}`);
  };
  const click = async (selector) => {
    const point = await evaluate(`(() => { const element = document.querySelector(${JSON.stringify(selector)}); if (!element) throw new Error('Missing element'); element.scrollIntoView({ block: 'nearest' }); const rect = element.getBoundingClientRect(); return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }; })()`);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 });
    await sleep(450);
  };
  const resize = async (width, height) => {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await sleep(400);
  };
  const screenshot = async (name) => {
    await evaluate('window.scrollTo(0, 0)');
    const result = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    writeFileSync(join(output, `${name}.png`), Buffer.from(result.data, 'base64'));
  };
  const layout = () => evaluate(`(() => {
    const sidebar = document.querySelector('aside[aria-label="主导航"]');
    const hero = document.querySelector('section[aria-labelledby="dashboard-title"]');
    const cards = [...document.querySelectorAll('main section[aria-labelledby]')].filter(e => e !== hero);
    const box = e => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; };
    const time = document.querySelector('header time');
    const greeting = document.querySelector('[data-campus-greeting]');
    const welcome = greeting.querySelector('strong');
    const toolbar = time.closest('header');
    return {
      viewport: innerWidth, scrollWidth: document.documentElement.scrollWidth,
      sidebar: box(sidebar), sidebarDisplay: getComputedStyle(sidebar).display,
      hero: box(hero), heroRadius: getComputedStyle(hero).borderRadius,
      clock: box(document.querySelector('header time').parentElement),
      profile: box(document.querySelector('header details:last-child > summary')),
      copy: box(hero.querySelector('[data-page-motto]')), actions: box(hero.querySelector('[class*="heroActions"]')),
      mottoFont: getComputedStyle(hero.querySelector('[data-page-motto]')).fontFamily,
      time: time.textContent, datetime: time.getAttribute('datetime'),
      expectedTime: new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(new Date()),
      greeting: greeting.textContent.trim(), greetingChildren: greeting.children.length,
      greetingSize: parseFloat(getComputedStyle(welcome).fontSize), greetingVisible: getComputedStyle(greeting).display !== 'none',
      greetingFits: welcome.scrollWidth <= welcome.clientWidth + 1, greetingTitle: welcome.title,
      headerBoxes: [time.parentElement, greeting, toolbar.querySelector('form'), ...toolbar.querySelectorAll('details > summary')].map(box).filter(rect => rect.width > 0 && rect.height > 0),
      copyColors: [...document.querySelectorAll('main [class*="emptyState"] p, main [class*="emptyState"] h4, main [class*="overviewHeader"] p, main [class*="overviewHeader"] > span, main [class*="deviceOverview"] p, main [class*="deviceChecks"] span, main [class*="deviceChecks"] strong, main [class*="cardHeading"] > a, main a[class*="shortcut"] > span:last-child')].map(e => ({ text: e.textContent.trim(), color: getComputedStyle(e).color })),
      mottoColor: getComputedStyle(hero.querySelector('[data-page-motto]')).color,
      toolbarText: document.querySelector('header:has(time)').innerText, clientWidth: document.documentElement.clientWidth,
      cards: cards.map(box), expanded: document.querySelector('aside button[aria-expanded]').getAttribute('aria-expanded'),
      labels: [...document.querySelectorAll('#desktop-campus-navigation a > span')].map(box),
      navNames: [...document.querySelectorAll('#desktop-campus-navigation a')].map(e => ({ label: e.getAttribute('aria-label'), title: e.title })),
      images: [...document.querySelectorAll('main img, [data-campus-backdrop] img')].map(e => ({ src: e.src, loaded: e.complete && e.naturalWidth > 0 })),
      navSizes: [...document.querySelectorAll('#desktop-campus-navigation a')].map(e => ({ hitbox: box(e), icon: box(e.querySelector('svg')) })),
      backdrop: box(document.querySelector('[data-campus-backdrop]')),
      panoramaCount: document.querySelectorAll('img[src*="app-header-campus"]').length,
      palette: ['--campus-sky-left', '--campus-sky-center', '--campus-sky-right', '--campus-haze', '--campus-water'].map(key => getComputedStyle(document.querySelector('[data-campus-backdrop]')).getPropertyValue(key).trim()),
      sidebarScene: box(sidebar.querySelector('[aria-hidden="true"]:has(img[src*="sidebar-campus-footer"])')),
      text: document.body.innerText
    };
  })()`);
  const featureLayout = () => evaluate(`(() => {
    const box = e => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; };
    const banner = document.querySelector('main header[aria-labelledby="feature-title"]');
    const backdrop = document.querySelector('[data-campus-backdrop]');
    const toolbar = document.querySelector('header:has(time)');
    return {
      pathname: location.pathname, viewport: innerWidth, scrollWidth: document.documentElement.scrollWidth,
      title: document.querySelector('#feature-title').textContent, heading: box(document.querySelector('#feature-title')),
      motto: banner.querySelector('[data-page-motto]').textContent, mottoFont: getComputedStyle(banner.querySelector('[data-page-motto]')).fontFamily,
      bannerText: banner.textContent, bannerParagraphs: banner.querySelectorAll('p').length,
      greeting: toolbar.querySelector('[data-campus-greeting]').textContent.trim(),
      mottoColor: getComputedStyle(banner.querySelector('[data-page-motto]')).color,
      copyColors: [...document.querySelectorAll('main section p, main section [class*="badge"], main section [class*="back"]')].map(e => {
        const style = getComputedStyle(e);
        return { text: e.textContent.trim(), color: style.color, background: style.backgroundColor === 'rgba(0, 0, 0, 0)' ? 'rgb(255, 255, 255)' : style.backgroundColor };
      }),
      banner: box(banner), card: box(document.querySelector('main section')),
      clock: box(toolbar.querySelector('time').parentElement), toolbar: box(toolbar), backdrop: box(backdrop),
      variant: backdrop.dataset.campusBackdrop, panoramaCount: document.querySelectorAll('img[src*="app-header-campus"]').length,
      preservesImage: backdrop.querySelector('img') === window.__campusImage
    };
  })()`);
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    const originalFetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.includes('/api/auth/refresh')) return Promise.resolve(new Response(JSON.stringify({ ok: true, data: {
        accessToken: 'isolated-ui-test', accessTokenExpiresAt: Date.now() + 3600000,
        user: { id: 'ui-test', name: '林同学', studentNo: 'UI2026001', email: 'ui@example.test', phone: null, avatarUrl: null, status: 'active', emailVerified: true, createdAt: new Date().toISOString() }
      } }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
      if (url.includes('/api/v1/journal-')) {
        const query = new URL(url, location.href).searchParams;
        const data = url.includes('/journal-overview') ? {
          month: query.get('month'), timezone: 'Asia/Shanghai', diaryCount: 0, noteCount: 0, recordedDays: 0,
          days: [], tags: [], memories: [], preferences: { version: 1, favoriteTags: [] },
          storage: { usedBytes: 0, quotaBytes: 524288000, maxImageBytes: 8388608 }
        } : { items: [], nextCursor: null, hasMore: false };
        return Promise.resolve(new Response(JSON.stringify({ ok: true, data }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
      }
      // Keep every unrelated module/provider request inside the fixture boundary.
      if (url.includes('/api/v1/')) return Promise.resolve(new Response(JSON.stringify({ok:false,error:{code:'INTERNAL_ERROR',message:'此模块未接入隔离测试服务'}}),{status:503,headers:{'Content-Type':'application/json'}}));
      return originalFetch(input, init);
    };
  ` });
  await resize(1440, 1000);
  await send('Page.navigate', { url: `${base}/app` });
  await ready();
  let current = await layout();
  check('Desktop starts expanded at 252px', current.sidebar.width === 252 && current.expanded === 'true');
  check('Removed footer slogan and AI summary', !current.text.includes('连接校园，让成长发生') && !current.text.includes('AI 今日摘要'));
  check('No robot artwork anywhere on dashboard', !current.images.some(e => e.src.includes('/robot/')));
  check('Panorama is full-width and no longer a rounded card', current.hero.x === 252 && current.hero.width === current.clientWidth - 252 && current.heroRadius === '0px');
  check('Clock and hero copy share the left gutter', Math.abs(current.clock.x - current.copy.x) < 1 && current.clock.x - 252 >= 24 && current.clock.x - 252 <= 40);
  check('Profile is aligned right with matching breathing room', Math.abs(current.clientWidth - current.profile.x - current.profile.width - (current.copy.x - 252)) < 1);
  check('Workbench panorama is substantially shorter', current.hero.height <= 140 && current.cards[0].y < 310 && current.backdrop.height <= 245);
  check('Greeting includes the username without secondary description', personalGreeting(current.greeting) && current.greetingChildren === 1 && !current.toolbarText.includes('从容安排每一天'));
  check('Greeting is larger and the full name remains accessible', current.greetingSize >= 22 && current.greetingFits && current.greetingTitle === current.greeting);
  check('Clock displays valid HH:mm:ss and correct datetime metadata', /^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(current.time) && current.datetime === current.time && clockDistance(current.time, current.expectedTime) <= 1);
  const initialTime = current.time;
  await sleep(1250);
  current = await layout();
  check('Clock updates every second', current.time !== initialTime && clockDistance(current.time, current.expectedTime) <= 1);
  await evaluate(`(() => { window.__clockHiddenDescriptor = Object.getOwnPropertyDescriptor(document, 'hidden'); Object.defineProperty(document, 'hidden', { configurable: true, value: true }); document.dispatchEvent(new Event('visibilitychange')); })()`);
  await sleep(100);
  const pausedTime = await evaluate(`document.querySelector('header time').textContent`);
  await sleep(1250);
  check('Clock pauses when receiving the hidden-page signal', await evaluate(`document.querySelector('header time').textContent`) === pausedTime);
  await evaluate(`(() => { const descriptor = window.__clockHiddenDescriptor; if (descriptor) Object.defineProperty(document, 'hidden', descriptor); else delete document.hidden; delete window.__clockHiddenDescriptor; document.dispatchEvent(new Event('visibilitychange')); })()`);
  await sleep(100);
  current = await layout();
  check('Clock refreshes immediately on visibility restore', clockDistance(current.time, current.expectedTime) <= 1);
  check('Workbench descriptions and labels have readable contrast', current.copyColors.length >= 20 && current.copyColors.every(item => contrastRatio(item.color) >= 4.5));
  check('Workbench handwriting is clear against the campus sky', contrastRatio(current.mottoColor, 'rgb(176, 219, 254)') >= 4.5);
  check('Workbench uses coordinated handwritten typography', current.mottoFont.includes('KaiTi'));
  check('Campus artwork loaded', current.images.length === 1 && current.images.every(e => e.loaded));
  check('Toolbar and page share exactly one panorama', current.panoramaCount === 1 && current.backdrop.y === 0);
  check('Theme uses colors sampled from the source image', current.palette.join(',') === '#b8defd,#b5ddfd,#b0dbfe,#d7edfe,#d1eafb');
  check('Expanded navigation has larger icons and selection targets', current.navSizes.every(e => e.icon.width === 24 && e.hitbox.height >= 50));
  check('Larger sidebar campus scene', current.sidebarScene.height >= 210);
  await screenshot('desktop-expanded');

  await click('aside button[aria-expanded] img');
  current = await layout();
  check('Clicking Logo collapses navigation to 88px', current.sidebar.width === 88 && current.expanded === 'false' && current.hero.x === 88);
  check('Collapsed labels hidden but names and tooltips retained', current.labels.every(e => e.width === 0) && current.navNames.every(e => e.label && e.title === e.label));
  check('Collapsed navigation has 30px icons and large selection tiles', current.navSizes.every(e => e.icon.width === 30 && e.icon.height === 30 && e.hitbox.width >= 58 && e.hitbox.height >= 54));
  check('Collapse preference is persisted', await evaluate(`localStorage.getItem('orulink:sidebar-collapsed') === 'true'`));
  await screenshot('desktop-collapsed');
  await click('#desktop-campus-navigation a[href="/app/tasks"]');
  check('Icon-only navigation opens destination', await evaluate(`location.pathname === '/app/tasks' && document.querySelector('main').innerText.includes('待办与计划')`));
  check('Collapse remains across route changes', await evaluate(`document.querySelector('aside').getBoundingClientRect().width === 88`));
  await click('#desktop-campus-navigation a[href="/app"]');
  await ready();
  await send('Page.reload');
  await ready();
  current = await layout();
  check('Collapse remains after refresh', current.sidebar.width === 88 && current.expanded === 'false');

  await evaluate(`document.querySelector('aside button[aria-expanded]').focus()`);
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await sleep(400);
  check('Keyboard Enter expands Logo toggle', (await layout()).sidebar.width === 252);

  const features = [];
  // Implemented modules have dedicated real-API browser suites; keep these generic placeholder-header checks scoped.
  const featurePaths = await evaluate(`[...document.querySelectorAll('#desktop-campus-navigation a')].filter(e => !['/app','/app/courses','/app/tasks','/app/calendar','/app/organizations','/app/resources','/app/ledger','/app/diary','/app/assistant','/app/devices'].includes(e.getAttribute('href'))).map(e => ({ path: e.getAttribute('href'), label: e.getAttribute('aria-label') }))`);
  await evaluate(`void (window.__campusImage = document.querySelector('[data-campus-backdrop] img'))`);
  for (const item of featurePaths) {
    await click(`#desktop-campus-navigation a[href="${item.path}"]`);
    await ready('#feature-title');
    const feature = await featureLayout();
    check(`${item.label}: correct route and title`, feature.pathname === item.path && feature.title === item.label);
    check(`${item.label}: 64px header preserves content space`, feature.banner.height <= 72 && feature.card.y <= 180 && feature.backdrop.height <= feature.toolbar.height + 88);
    check(`${item.label}: theme motto replaces branding and description`, feature.motto.length > 0 && feature.motto !== feature.title && feature.mottoFont.includes('KaiTi') && feature.bannerParagraphs === 1 && !feature.bannerText.includes('拾光校园 · 校园空间') && feature.heading.width <= 1);
    check(`${item.label}: personalized greeting is preserved`, personalGreeting(feature.greeting));
    check(`${item.label}: descriptions, status and links have readable contrast`, feature.copyColors.length >= (item.path === '/app/diary' ? 2 : 3) && feature.copyColors.every(copy => contrastRatio(copy.color, copy.background) >= 4.5));
    check(`${item.label}: theme wording is darker and clear`, contrastRatio(feature.mottoColor, 'rgb(176, 219, 254)') >= 4.5);
    check(`${item.label}: one continuous shared campus background`, feature.variant === 'compact' && feature.panoramaCount === 1 && feature.preservesImage);
    check(`${item.label}: title aligns with toolbar and no overflow`, Math.abs(feature.banner.x - feature.clock.x) < 1 && feature.scrollWidth <= feature.viewport);
    features.push(feature);
    if (['/app/courses', '/app/assistant', '/app/devices'].includes(item.path)) await screenshot(`feature-${item.path.split('/').at(-1)}`);
  }
  check('Every module has its own themed motto', new Set(features.map(feature => feature.motto)).size === featurePaths.length);
  await click('#desktop-campus-navigation a[href="/app"]');
  await ready();

  const responsive = [];
  for (const [width, height] of [[2560, 1440], [1920, 1080], [1440, 900], [1280, 800], [1100, 768], [1024, 768], [901, 768], [900, 1000], [768, 1024], [680, 960], [640, 960], [390, 844], [360, 800], [320, 760]]) {
    await resize(width, height);
    current = await layout();
    check(`No horizontal overflow at ${width}px`, current.scrollWidth <= width && current.cards.every(e => e.x >= -1 && e.x + e.width <= width + 1));
    check(`Responsive navigation at ${width}px`, width > 900 ? current.sidebarDisplay !== 'none' : current.sidebarDisplay === 'none');
    check(`Compact panorama and non-overlapping actions at ${width}px`, current.hero.height <= 160 && (current.copy.x + current.copy.width <= current.actions.x || current.copy.y + current.copy.height <= current.actions.y));
    if (width > 900) check(`Navigation remains reachable on ${width}x${height}`, current.navSizes.at(-1).hitbox.y + current.navSizes.at(-1).hitbox.height <= height);
    check(`Clock stays visible at ${width}px`, current.clock.width > 0 && current.clock.x >= 0 && current.clock.x + current.clock.width <= width && current.time.length === 8);
    check(`Seconds clock and header controls do not overlap at ${width}px`, nonOverlapping(current.headerBoxes));
    if (current.greetingVisible) check(`Larger greeting fits at ${width}px`, current.greetingSize >= 18 && current.greetingFits);
    check(`Header right inset is preserved at ${width}px`, current.clientWidth - current.profile.x - current.profile.width >= 17);
    if (width > 900) check(`No centered left gap at ${width}px`, Math.abs(current.clock.x - current.copy.x) < 1 && current.copy.x - 252 <= 40);
    const overlaps = await evaluate(`(() => [...document.querySelectorAll('main [class*="cardHeading"]')].some(e => { const title = e.querySelector('h3'); const link = e.querySelector('a'); return link && title.getBoundingClientRect().right > link.getBoundingClientRect().left; }))()`);
    check(`Card heading links do not overlap at ${width}px`, !overlaps);
    responsive.push({ width, height, hero: current.hero, cards: current.cards });
    if ([2560, 1920, 1280, 768, 390, 320].includes(width)) await screenshot(`responsive-${width}`);
  }

  await click('summary[aria-label="新建内容"]');
  check('Mobile create menu remains usable in the search row', await evaluate(`(() => { const summary = document.querySelector('summary[aria-label="新建内容"]'); const panel = summary.nextElementSibling; return summary.parentElement.open && panel.getBoundingClientRect().top >= summary.getBoundingClientRect().bottom; })()`));
  await click('summary[aria-label="新建内容"]');
  await resize(1440, 900);
  await click('aside button[aria-expanded]');
  await resize(390, 844);
  await click('button[aria-label="打开主导航"]');
  check('Mobile drawer opens even with desktop collapsed', await evaluate(`document.querySelector('dialog').open && [...document.querySelectorAll('#mobile-campus-navigation a > span')].every(e => e.getBoundingClientRect().width > 0)`));
  await screenshot('mobile-drawer');
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await sleep(200);
  check('Escape closes mobile drawer', await evaluate(`!document.querySelector('dialog').open`));
  await click('button[aria-label="打开主导航"]');
  await click('#mobile-campus-navigation a[href="/app/tasks"]');
  check('Mobile link navigates and closes drawer', await evaluate(`location.pathname === '/app/tasks' && !document.querySelector('dialog').open`));
  await ready('#feature-title');
  let mobileFeature = await featureLayout();
  check('Mobile feature header stays compact with a single panorama', mobileFeature.banner.height <= 72 && mobileFeature.panoramaCount === 1 && mobileFeature.scrollWidth <= 390);
  await screenshot('feature-mobile-390');
  await resize(320, 760);
  mobileFeature = await featureLayout();
  check('Compact module layout also fits 320px', mobileFeature.banner.height <= 72 && mobileFeature.scrollWidth <= 320);
  await resize(390, 844);
  await click('button[aria-label="打开主导航"]');
  await click('dialog a[aria-label="拾光校园 工作台"]');
  await ready();
  await click('button[aria-label="打开主导航"]');
  await resize(1440, 900);
  check('Drawer closes when returning to desktop', await evaluate(`!document.querySelector('dialog').open`));

  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  check('Reduced-motion preference is respected', await evaluate(`parseFloat(getComputedStyle(document.querySelector('aside')).transitionDuration) < 0.001`));
  await click('aside button[aria-expanded]');
  check('Logo expands again without navigation', await evaluate(`location.pathname === '/app' && document.querySelector('aside').getBoundingClientRect().width === 252`));
  const blocked = await send('Page.addScriptToEvaluateOnNewDocument', { source: `Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('Storage disabled for regression test', 'SecurityError'); } });` });
  await send('Page.reload');
  await ready();
  check('Blocked localStorage still renders default expanded navigation', (await layout()).sidebar.width === 252);
  await click('aside button[aria-expanded]');
  check('Blocked localStorage does not prevent toggling', (await layout()).sidebar.width === 88);
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: blocked.identifier });
  check('No uncaught browser runtime exceptions', exceptions.length === 0);
  writeFileSync(join(output, 'report.json'), JSON.stringify({ startedAt: new Date(startedAt).toISOString(), elapsedMs: Date.now() - startedAt, checks: report, responsive, features, exceptions }, null, 2));
  console.log(`\n${report.length} checks passed in ${((Date.now() - startedAt) / 1000).toFixed(1)}s. Screenshots: ${output}`);
} finally {
  clearTimeout(watchdog);
  socket?.close();
  stopBrowser();
  await sleep(200);
  try { rmSync(profile, { recursive: true, force: true, maxRetries: 2, retryDelay: 200 }); }
  catch { console.warn(`临时 profile 未能删除，可稍后清理：${profile}`); }
  console.log('测试进程与浏览器已清理。');
}
