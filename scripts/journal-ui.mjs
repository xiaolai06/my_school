/** Real Chrome + isolated Express/SQLite + self-owned Vite. Never loads .env or the business DB. 60s watchdog. */
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

Object.assign(process.env, { NODE_ENV: 'test', DATABASE_FILE: ':memory:', JWT_ACCESS_SECRET: 'journal-ui-isolated-access-not-production', JWT_REFRESH_SECRET: 'journal-ui-isolated-refresh-not-production' });
const output = resolve(process.env.JOURNAL_QA_OUTPUT ?? 'tmp/validation/journal-ui'); mkdirSync(output, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), 'orulink-journal-ui-'));
const browser = ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'].find(existsSync);
assert.ok(browser, 'Chrome/Edge required');
let child, socket, vite, server, db; let phase = 'initialize';
const tasks = new Map(); const exceptions = []; const checks = []; const readingLayouts = []; let sequence = 0; const startedAt = Date.now();
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const contrast = (foreground, background) => {
  const luminance = color => {
    const rgb = color.match(/[\d.]+/g)?.slice(0, 3).map(Number); assert.equal(rgb?.length, 3);
    const linear = rgb.map(channel => { const value = channel / 255; return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4; });
    return linear[0] * .2126 + linear[1] * .7152 + linear[2] * .0722;
  };
  const first = luminance(foreground), second = luminance(background);
  return (Math.max(first, second) + .05) / (Math.min(first, second) + .05);
};
function stopBrowser() {
  if (!child?.pid || child.exitCode !== null) return;
  try { execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { timeout: 5000, stdio: 'ignore' }); } catch { child.kill(); }
}
const watchdog = setTimeout(() => { console.error(`FAIL 60s watchdog (${phase})`); stopBrowser(); process.exit(1); }, 60000);
const check = (name, value) => { assert.ok(value, name); checks.push(name); console.log(`PASS ${name}`); };
console.log('Journal UI: real journal HTTP, memory DB, synthetic session, isolated browser; all owned servers/processes cleaned.');
try {
  const [{ createServer }, { default: express }, { openDatabase, createDatabaseAccess }, { createAuthRepository }, { issueTokens }, { JournalService }, { createJournalRouter }, { errorHandler }, { default: sharp }] = await Promise.all([
    import('vite'), import('express'), import('../apps/server/src/db/index.ts'), import('../apps/server/src/modules/auth/auth.repository.ts'), import('../apps/server/src/lib/jwt.ts'),
    import('../apps/server/src/modules/journal/service.ts'), import('../apps/server/src/modules/journal/routes.ts'), import('../apps/server/src/middleware/error.ts'), import('sharp'),
  ]);
  db = openDatabase(':memory:'); const database = createDatabaseAccess(db); const repo = createAuthRepository(database);
  const user = repo.insertUser({ name: '测试同学', studentNo: '20269901', email: 'journal-ui@example.test', phone: '13999990001', passwordHash: 'not-a-login-secret' });
  const tokens = issueTokens({ id: user.id, studentNo: user.student_no, email: user.email });
  repo.insertRefreshToken({ userId: user.id, sessionId: tokens.sessionId, jti: tokens.refreshJti, token: tokens.refreshToken, expiresAt: new Date(tokens.refreshExpiresAt), userAgent: null, ipAddress: null });
  const peer = repo.insertUser({ name: '另一账号', studentNo: '20269902', email: 'peer-ui@example.test', phone: '13999990002', passwordHash: 'not-a-login-secret' });
  const peerToken = issueTokens({ id: peer.id, studentNo: peer.student_no, email: peer.email });
  repo.insertRefreshToken({ userId: peer.id, sessionId: peerToken.sessionId, jti: peerToken.refreshJti, token: peerToken.refreshToken, expiresAt: new Date(peerToken.refreshExpiresAt), userAgent: null, ipAddress: null });
  const peerSession = { accessToken: peerToken.accessToken, accessTokenExpiresAt: peerToken.accessExpiresAt, user: { id: peer.id, name: peer.name, studentNo: peer.student_no, email: peer.email, phone: peer.phone, avatarUrl: null, status: 'active', emailVerified: false, createdAt: peer.created_at } };
  const service = new JournalService(database);
  vite = await createServer({ root: resolve('apps/web'), configFile: resolve('apps/web/vite.config.ts'), envFile: false, mode: 'test', server: { host: '127.0.0.1', port: 0, strictPort: false } }); await vite.listen();
  const base = `http://127.0.0.1:${vite.httpServer.address().port}`;
  const app = express();
  app.use((req, res, next) => {
    if (req.headers.origin === base) res.set({ 'Access-Control-Allow-Origin': base, 'Access-Control-Allow-Credentials': 'true', 'Access-Control-Allow-Headers': 'Authorization,Content-Type,Idempotency-Key,X-Content-Sha256', 'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS' });
    if (req.method === 'OPTIONS') res.sendStatus(200); else next();
  });
  app.use(express.json({ limit: '64kb' })); app.use(createJournalRouter(service));
  app.post('/api/auth/logout', (_req, res) => { repo.revokeAuthSession(tokens.sessionId); res.json({ ok: true, data: { loggedOut: true } }); });
  app.use(errorHandler);
  server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  const apiBase = `http://127.0.0.1:${server.address().port}`;
  const photo = join(profile, 'synthetic.png'); writeFileSync(photo, await sharp({ create: { width: 64, height: 48, channels: 3, background: '#b5ddfd' } }).png().toBuffer());
  child = spawn(browser, ['--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run', '--disable-extensions', '--disable-background-networking', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
  const portFile = join(profile, 'DevToolsActivePort'); for (let n = 0; n < 50 && !existsSync(portFile); n++) await sleep(100);
  assert.ok(existsSync(portFile), 'Browser started'); const debugPort = readFileSync(portFile, 'utf8').split('\n')[0].trim();
  const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`, { signal: AbortSignal.timeout(5000) })).json();
  socket = new WebSocket(targets.find(item => item.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error('CDP open timeout')), 5000); socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true }); });
  socket.addEventListener('message', event => {
    let response; try { response = JSON.parse(event.data); } catch { return; }
    if (response.id) { const task = tasks.get(response.id); if (!task) return; tasks.delete(response.id); clearTimeout(task.timer); response.error ? task.reject(new Error(JSON.stringify(response.error))) : task.resolve(response.result); }
    else if (response.method === 'Runtime.exceptionThrown') exceptions.push(response.params.exceptionDetails);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence; const timer = setTimeout(() => { tasks.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 5000);
    tasks.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => { const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails)); return result.result.value; };
  const wait = async (expression, name = expression) => {
    phase = name; for (let n = 0; n < 60; n++) { if (await evaluate(expression)) return; await sleep(80); }
    throw new Error(`Wait timeout ${name}: ${await evaluate('document.body.innerText')}`);
  };
  const clickText = async (text, scope = 'document') => { await evaluate(`(() => { const scope=${scope}; const button=[...scope.querySelectorAll('button')].find(b => b.textContent.trim()===${JSON.stringify(text)}); if (!button) throw new Error('Missing button: '+${JSON.stringify(text)}); button.click(); })()`); await sleep(70); };
  const field = async (label, value) => {
    if (label === '日期') {
      await evaluate(`document.querySelector('dialog[open] button[aria-label="日期"]').click()`); await sleep(70);
      await evaluate(value ? `document.querySelector('dialog[open] button[data-day="${value}"]').click()` : `[...document.querySelectorAll('dialog[open] button')].find(b=>b.textContent==='清除日期').click()`); await sleep(70); return;
    }
    await evaluate(`(() => { const scope=document.querySelector('dialog[open]'); const label=[...scope.querySelectorAll('label')].find(l => l.firstChild?.textContent===${JSON.stringify(label)}); const input=label?.querySelector('input') ?? scope.querySelector('input[aria-label='+${JSON.stringify(label)}+']'); if (!input) throw new Error('Missing field'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(value)}); input.dispatchEvent(new Event('input',{bubbles:true})); })()`);
  };
  const setValue = async (selector, value) => evaluate(`(() => { const input=document.querySelector(${JSON.stringify(selector)}); if (!input) throw new Error('Missing input'); Object.getOwnPropertyDescriptor(input.tagName==='TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(value)}); input.dispatchEvent(new Event('input',{bubbles:true})); })()`);
  const signalChange = async (owner = user.id) => evaluate(`(() => { const peer=new BroadcastChannel('orulink:journal:changed'); peer.postMessage({type:'changed',ownerId:${JSON.stringify(owner)}}); peer.close(); })()`);
  const closeDialog = async () => { await evaluate(`document.querySelector('dialog[open]:last-of-type button[aria-label="关闭窗口"]').click()`); await sleep(70); };
  const openReader = async title => { await clickText(title); await wait(`!!document.querySelector('dialog[open] article')`, 'reader open'); };
  const resize = async (width, height = 1000) => { await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }); await sleep(100); };
  const screenshot = async name => { const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }); writeFileSync(join(output, `${name}.png`), Buffer.from(shot.data, 'base64')); };
  await send('Page.enable'); await send('Runtime.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.confirm = () => true;
    window.__journalUrls = new Set(); const create = URL.createObjectURL.bind(URL), revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = blob => { const url=create(blob); window.__journalUrls.add(url); return url; };
    URL.revokeObjectURL = url => { window.__journalUrls.delete(url); revoke(url); };
    const originalFetch=window.fetch.bind(window); window.fetch=(input,init)=> {
      const url=typeof input==='string'?input:input instanceof Request?input.url:String(input); const path=new URL(url,location.href).pathname;
      if(path==='/api/auth/refresh') return Promise.resolve(new Response(JSON.stringify({ok:true,data:window.__refreshSessionOverride ?? {accessToken:${JSON.stringify(tokens.accessToken)},accessTokenExpiresAt:${tokens.accessExpiresAt},user:${JSON.stringify({ id: user.id, name: user.name, studentNo: user.student_no, email: user.email, phone: user.phone, avatarUrl: null, status: 'active', emailVerified: false, createdAt: user.created_at })}}}),{status:200,headers:{'Content-Type':'application/json'}}));
      if(window.__expireNextJournalCreate && path==='/api/v1/journal-entries' && init?.method==='POST') { window.__expireNextJournalCreate=false; return Promise.resolve(new Response(JSON.stringify({ok:false,error:{code:'TOKEN_EXPIRED',message:'测试过期'}}),{status:401,headers:{'Content-Type':'application/json'}})); }
      if(window.__failNextJournalCreate && path==='/api/v1/journal-entries' && init?.method==='POST') { window.__failNextJournalCreate=false; return Promise.resolve(new Response(JSON.stringify({ok:false,error:{code:'INTERNAL_ERROR',message:'隔离保存失败'}}),{status:503,headers:{'Content-Type':'application/json'}})); }
      if(path.startsWith('/api/')) { if(!/^\\/api\\/(auth\\/logout|v1\\/(journal-|uploads))/.test(path)) return Promise.resolve(new Response(JSON.stringify({ok:false,error:{code:'NOT_FOUND',message:'Test scope only'}}),{status:404,headers:{'Content-Type':'application/json'}})); const parsed=new URL(url,location.href); return originalFetch(${JSON.stringify(apiBase)}+parsed.pathname+parsed.search,init); }
      return originalFetch(input,init);
    };
  ` });
  await resize(1440); await send('Page.navigate', { url: `${base}/app/diary` });
  await wait(`!!document.querySelector('[data-journal-workspace]') && document.body.innerText.includes('这里还没有记录')`, 'empty workspace');
  check('Three real content views with tags integrated in the sidebar', await evaluate(`[...document.querySelectorAll('nav[aria-label="日记视图"] button')].length===3 && !document.querySelector('nav[aria-label="日记视图"]').textContent.includes('标签分类')`) && service.list(user.id, {}).items.length === 0);
  check('Existing campus image preserved', await evaluate(`document.querySelectorAll('img[src*="app-header-campus"]').length===1`));
  check('Journal search lives in its header with no duplicate range or refresh controls', await evaluate(`!!document.querySelector('input[aria-label="搜索日记"]').closest('[class*="workspaceToolbar"]') && !document.querySelector('button[aria-label="刷新日记"], button[aria-label="切换记录时间范围"]')`));
  check('Journal omits the global footer, bare privacy line and image quota text', await evaluate(`!document.querySelector('[data-app-footer]') && !document.body.innerText.includes('图片空间') && !document.body.innerText.includes('日记与图片默认仅你可见')`));
  check('Calendar and recycle bin are complete rounded cards', await evaluate(`parseFloat(getComputedStyle(document.querySelector('section[aria-label="日记日历"]')).borderRadius)>=16 && parseFloat(getComputedStyle(document.querySelector('button[aria-label="回收站"]')).borderRadius)>=16`));
  const jumpYear = async year => {
    await evaluate(`document.querySelector('button[aria-label="选择年份"]').click()`); await sleep(50);
    await setValue('input[aria-label="搜索选择年份"]', year); await sleep(50);
    await evaluate(`[...document.querySelectorAll('[role="option"]')].find(b=>b.textContent.trim()===${JSON.stringify(year + ' 年')}).click()`); await sleep(50);
  };
  const jumpMonth = async month => {
    await evaluate(`document.querySelector('button[aria-label="选择月份"]').click()`); await sleep(50);
    await evaluate(`[...document.querySelectorAll('[role="option"]')].find(b=>b.textContent.trim()===${JSON.stringify(month + ' 月')}).click()`); await sleep(50);
  };
  await jumpYear('2000'); await jumpMonth('2');
  check('Searchable year and month grids jump directly to leap-year February', await evaluate(`document.querySelectorAll('section[aria-label="日记日历"] [class*="calendarGrid"] button').length===29 && !!document.querySelector('button[aria-label^="2000-02-29"]')`));
  await jumpMonth('1'); check('Calendar lower boundary disables previous month', await evaluate(`document.querySelector('button[aria-label="上个月"]').disabled`));
  await jumpYear('2100'); await jumpMonth('12'); check('Calendar upper boundary disables next month', await evaluate(`document.querySelector('button[aria-label="下个月"]').disabled`));
  const { journalWeekRange, journalToday } = await import('@orulink/shared');
  const weekRange = journalWeekRange(); const today = journalToday();
  const probe = journalDate => service.create(user.id, { journalDate, content: '周范围验证', title: `周验证 ${journalDate}`, format: 'markdown' });
  const weekProbes = [probe(weekRange.dateFrom), probe(today), probe(new Date(Date.parse(weekRange.dateFrom+'T00:00:00Z')-86400000).toISOString().slice(0,10))];
  await clickText('今日');
  await wait(`document.querySelectorAll('[data-journal-entry]').length===1 && document.querySelector('[class*="listHeading"]').textContent.includes('今日')`, 'today scope');
  check('Today shortcut selects the day and jumps to current records', await evaluate(`document.querySelector('[aria-label="日记快捷时间范围"] button[aria-pressed="true"]').textContent==='今日' && document.querySelectorAll('section[aria-label="日记日历"] button[aria-pressed="true"]').length===2`));
  await clickText('本周');
  await wait(`document.querySelectorAll('[data-journal-entry]').length===2`, 'week scope');
  check('Week shortcut fetches a complete Monday to Sunday interval across months', await evaluate(`document.body.innerText.includes(${JSON.stringify('周验证 '+weekRange.dateFrom)}) && document.body.innerText.includes(${JSON.stringify('周验证 '+today)}) && document.querySelector('[class*="listHeading"]').textContent.includes('周一至周日')`));
  check('Week shortcut visibly selects the button and calendar interval', await evaluate(`document.querySelector('[aria-label="日记快捷时间范围"] button[aria-pressed="true"]').textContent==='本周' && document.querySelectorAll('section[aria-label="日记日历"] button[class*="weekDay"]').length>0`));
  await clickText('本月'); await wait(`document.querySelectorAll('[data-journal-entry]').length===${weekProbes.filter(entry=>entry.journalDate.startsWith(today.slice(0,7))).length}`, 'month scope');
  check('Month shortcut resets week filtering and displays the current month', await evaluate(`document.querySelector('[aria-label="日记快捷时间范围"] button[aria-pressed="true"]').textContent==='本月' && !document.querySelector('section[aria-label="日记日历"] button[class*="weekDay"]')`));
  for (const entry of weekProbes) db.prepare('DELETE FROM journal_entries WHERE id=?').run(entry.id);
  await signalChange(); await wait(`document.body.innerText.includes('这里还没有记录')`, 'probe cleanup sync');
  await clickText('写日记'); await wait(`!!document.querySelector('textarea[aria-label="日记正文"]')`, 'editor');
  check('Editor uses custom date, time, weather and template controls', await evaluate(`!document.querySelector('dialog select,dialog datalist,dialog input[type="date"],dialog input[type="time"]') && !!document.querySelector('dialog button[aria-label="日期"]') && !!document.querySelector('dialog button[aria-label="选择小时"]')`));
  await evaluate(`[...document.querySelectorAll('dialog [aria-label="心情"] button')].find(b=>b.textContent.includes('放松')).click()`);
  check('Twelve preset moods show a clear selected state', await evaluate(`document.querySelectorAll('dialog [aria-label="心情"] button').length===12 && document.querySelector('dialog [aria-label="心情"] button[aria-pressed="true"]').textContent.includes('放松')`));
  await setValue('input[aria-label="自定义心情"]', '有点想家');
  await evaluate(`document.querySelector('input[aria-label="自定义心情"]').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))`);
  check('Custom mood accepts Enter without submitting the diary', await evaluate(`document.querySelector('[class*="customMood"]').textContent.includes('有点想家') && !!document.querySelector('dialog[open]')`) && service.list(user.id, {}).items.length===0);
  await evaluate(`document.querySelector('dialog button[aria-label="日记模板"]').click()`); await sleep(50);
  await evaluate(`[...document.querySelectorAll('dialog [role="option"]')].find(b=>b.textContent==='学习笔记').click()`); await sleep(50);
  check('Learning template inserts editable Markdown table and tasks', await evaluate(`document.querySelector('textarea[aria-label="日记正文"]').value.includes('| 知识点 | 我的理解 |')`));
  await evaluate(`document.querySelector('dialog button[aria-label="日记模板"]').click()`); await sleep(50);
  await evaluate(`[...document.querySelectorAll('dialog [role="option"]')].find(b=>b.textContent==='每周回顾').click()`); await sleep(50);
  check('Replacing a nonempty template opens a custom confirmation', await evaluate(`document.querySelectorAll('dialog[open]').length===2 && document.querySelector('textarea[aria-label="日记正文"]').value.includes('| 知识点 |')`));
  await clickText('取消', `document.querySelector('dialog[open]:last-of-type')`);
  await field('标题', '校园回忆'); await field('地点', '图书馆'); await field('天气', '自填天气');
  const content = '# 安全标题\n\n**校园** · ~~旧念头~~\n\n- [x] 实验\n\n| 今天 | 记录 |\n| --- | --- |\n| 学习 | 完成 |\n\n<script>window.__xss=1</script>\n\n[危险](javascript:alert(1))\n\n![追踪图片](https://example.invalid/tracker.png)';
  await setValue('textarea[aria-label="日记正文"]', content);
  await setValue('input[aria-label="自定义标签"]', '自定义研究'); await clickText('添加标签', `document.querySelector('dialog[open]')`);
  await field('日期', ''); await clickText('保留草稿并关闭', `document.querySelector('dialog[open]')`); await clickText('写日记');
  check('Draft recovery preserves content and custom mood with unfinished date', await evaluate(`document.querySelector('textarea[aria-label="日记正文"]').value===${JSON.stringify(content)} && document.querySelector('dialog button[aria-label="日期"]').textContent.includes('选择日期') && document.querySelector('[class*="customMood"]').textContent.includes('有点想家')`));
  await field('日期', new Date(Date.now()+8*3600000).toISOString().slice(0,10));
  const doc = await send('DOM.getDocument'); const fileNode = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: 'input[type="file"][aria-label="选择日记图片"]' });
  await send('DOM.setFileInputFiles', { nodeId: fileNode.nodeId, files: [photo] });
  await wait(`document.querySelectorAll('dialog[open] img').length===1 && !document.body.innerText.includes('正在上传并校验')`, 'private image upload');
  await clickText('插入正文', `document.querySelector('dialog[open]')`); await clickText('分屏', `document.querySelector('dialog[open]')`);
  await wait(`!!document.querySelector('[data-journal-markdown] table')`, 'Markdown preview');
  check('GFM tables, bold and task lists render safely', await evaluate(`!!document.querySelector('[data-journal-markdown] strong') && !!document.querySelector('[data-journal-markdown] input[type="checkbox"]') && !window.__xss && !document.querySelector('[data-journal-markdown] script')`));
  check('External tracking images and dangerous URLs not rendered', await evaluate(`![...document.querySelectorAll('[data-journal-markdown] img')].some(img=>!img.src.startsWith('blob:')) && ![...document.querySelectorAll('[data-journal-markdown] a')].some(a=>a.href.startsWith('javascript:'))`));
  await evaluate('window.__failNextJournalCreate=true'); await clickText('保存记录', `document.querySelector('dialog[open]')`); await wait(`document.body.innerText.includes('隔离保存失败')`, 'save failure');
  check('Failed save keeps text/images and never displays false success', service.list(user.id, {}).items.length===0 && await evaluate(`document.querySelector('textarea[aria-label="日记正文"]').value.includes('# 安全标题') && document.querySelectorAll('dialog[open] [class*="attachmentActions"]').length===1`));
  await clickText('保存记录', `document.querySelector('dialog[open]')`); await wait(`!document.querySelector('dialog[open]') && !!document.querySelector('[data-journal-entry]')`, 'save record');
  let entry = service.list(user.id, {}).items[0];
  check('Frontend persists title, metadata, custom tag and authenticated image', entry.title === '校园回忆' && entry.weather === '自填天气' && entry.location === '图书馆' && entry.tags.includes('自定义研究') && entry.mediaIds.length === 1 && entry.coverMediaId === entry.mediaIds[0]);
  check('Custom mood persists and displays in the card and sidebar', entry.mood==='有点想家' && await evaluate(`document.querySelector('[data-journal-entry]').textContent.includes('有点想家') && !!document.querySelector('button[aria-label="筛选心情 有点想家"]')`));
  const entryReading = await evaluate(`(() => {
    const card=document.querySelector('[data-journal-entry]'), meta=card.querySelector('[data-journal-meta]');
    const style=element=>{const s=getComputedStyle(element);return {size:parseFloat(s.fontSize),weight:Number(s.fontWeight),color:s.color,line:parseFloat(s.lineHeight)};};
    return { date:style(meta.querySelector('[data-journal-date]')), dateValue:meta.querySelector('[data-journal-date]').getAttribute('datetime'),
      time:style(meta.querySelector('[data-journal-clock]')), timeValue:meta.querySelector('[data-journal-clock]').textContent,
      facts:[...meta.querySelectorAll('[data-journal-fact]')].map(fact=>({kind:fact.dataset.journalFact,value:fact.querySelector('[class*="factValue"]').textContent,...style(fact.querySelector('[class*="factValue"]')),background:getComputedStyle(fact).backgroundColor})),
      summary:style(card.querySelector('[class*="entryCopy"] > p')), coverShare:card.querySelector('[class*="coverButton"]').getBoundingClientRect().width/(card.clientWidth-parseFloat(getComputedStyle(card).paddingLeft)-parseFloat(getComputedStyle(card).paddingRight)) };
  })()`);
  check('Date and clock have readable size and clear weight without inventing values', entryReading.date.size>=15 && entryReading.time.size>=15 && entryReading.date.weight>=600 && entryReading.dateValue===entry.journalDate && entryReading.timeValue===entry.localTime);
  check('Mood, location and weather are explicitly labeled, deep and legible', entryReading.facts.length===3 && entryReading.facts.every(fact=>fact.size>=14 && fact.weight>=500 && contrast(fact.color,fact.background)>=4.5) && entryReading.facts.find(fact=>fact.kind==='location').value===entry.location);
  check('Record text gets slightly more space without hiding the photo', entryReading.coverShare>=.265 && entryReading.coverShare<=.295 && entryReading.summary.size>=16 && entryReading.summary.line/entryReading.summary.size>=1.8);
  check('Calendar marker and monthly statistics reflect real saved record', await evaluate(`document.querySelector('[aria-label="本月记录统计"]').innerText.includes('1') && document.querySelectorAll('[class*="calendarGrid"] [class*="dayDot"]').length===1`));
  await screenshot('desktop');
  await openReader('校园回忆'); await wait(`!!document.querySelector('dialog[open] img[src^="blob:"]')`, 'reader photo');
  check('Reader tags use plain labels without a hashtag prefix', await evaluate(`![...document.querySelectorAll('dialog[open] [class*="tags"] button')].some(b=>b.textContent.includes('#'))`));
  check('Reading dialog shares the same real metadata and a comfortable line width', await evaluate(`(() => {const r=document.querySelector('dialog[open] article'), p=r.querySelector('[data-journal-markdown]'); return r.getBoundingClientRect().width<=820 && parseFloat(getComputedStyle(p).fontSize)>=16 && r.querySelectorAll('[data-journal-fact]').length===3;})()`));
  await evaluate(`document.querySelector('dialog[open] [class*="readerGallery"] img').click()`); await wait(`document.querySelectorAll('dialog[open]').length===2`, 'lightbox');
  check('Private image opens accessible modal preview', await evaluate(`document.querySelector('dialog[open]:last-of-type').innerText.includes('查看图片')`)); await closeDialog();
  await clickText('编辑记录', `document.querySelector('dialog[open]')`); await setValue('textarea[aria-label="日记正文"]', '本地草稿：不要丢失'); await clickText('保留草稿并关闭', `document.querySelector('dialog[open]')`);
  await openReader('校园回忆'); await clickText('编辑记录', `document.querySelector('dialog[open]')`);
  check('Close/reopen restores owner-scoped draft', await evaluate(`document.querySelector('textarea[aria-label="日记正文"]').value==='本地草稿：不要丢失' && document.body.innerText.includes('已恢复此账号')`));
  service.update(user.id, entry.id, { expectedVersion: entry.version, content: '另一个窗口的正式内容' });
  await clickText('保存记录', `document.querySelector('dialog[open]')`); await wait(`document.body.innerText.includes('服务器已有版本 v2')`, 'CAS conflict');
  check('Conflict keeps the local draft and does not overwrite remote content', await evaluate(`document.querySelector('textarea[aria-label="日记正文"]').value==='本地草稿：不要丢失'`) && service.get(user.id, entry.id).content === '另一个窗口的正式内容');
  await clickText('草稿另存为新记录', `document.querySelector('dialog[open]')`); await clickText('保存记录', `document.querySelector('dialog[open]')`); await wait(`!document.querySelector('dialog[open]')`, 'conflict copy save');
  check('Conflict copy is a new record with original remote intact', service.list(user.id, {}).items.length === 2 && service.get(user.id, entry.id).version === 2);
  await wait(`document.querySelectorAll('[data-journal-entry]').length===2`, 'history record list');
  await evaluate(`document.querySelector('[data-journal-entry="${entry.id}"] h3 button').click()`); await wait(`!!document.querySelector('dialog[open] article')`, 'history reader');
  await clickText('编辑记录', `document.querySelector('dialog[open]')`); await clickText('查看历史版本', `document.querySelector('dialog[open]')`);
  await wait(`!!document.querySelector('dialog [class*="versionList"] button')`, 'history list');
  await evaluate(`[...document.querySelectorAll('dialog [class*="versionList"] button')].find(button=>button.textContent.startsWith('v1 ')).click()`);
  await clickText('将此版本载入编辑器', `document.querySelector('dialog[open]')`);
  check('Historical snapshot reloads original Markdown and metadata into draft', await evaluate(`document.querySelector('textarea[aria-label="日记正文"]').value.includes('# 安全标题')`));
  await clickText('保存记录', `document.querySelector('dialog[open]')`); await wait(`!document.querySelector('dialog[open]')`, 'history restore save');
  check('Saving a historical snapshot creates a new version, not rollback', service.get(user.id, entry.id).version === 3 && service.versions(user.id, entry.id).items.length === 3);
  await evaluate(`[...document.querySelectorAll('aside[aria-label="日记筛选与统计"] button')].find(b=>b.textContent.startsWith('自定义研究')).click()`);
  await wait(`document.querySelector('[aria-label="当前筛选条件"]').innerText.includes('自定义研究') && document.querySelectorAll('[data-journal-entry]').length===2`, 'custom tag filter');
  check('Sidebar tags filter backend records without a separate view', await evaluate(`document.querySelectorAll('[data-journal-entry]').length===2 && document.querySelector('[data-journal-workspace]').dataset.view==='calendar'`));
  await evaluate(`document.querySelector('button[aria-label="筛选心情 有点想家"]').click()`);
  await wait(`document.querySelector('[aria-label="当前筛选条件"]').textContent.includes('有点想家') && document.querySelectorAll('[data-journal-entry]').length===2`, 'combined mood and tag');
  check('Mood and tag filters combine against persisted records', await evaluate(`document.querySelector('[aria-label="当前筛选条件"]').textContent.includes('自定义研究')`));
  await evaluate(`document.querySelector('button[aria-label="筛选心情"]').click()`); await sleep(50);
  await evaluate(`[...document.querySelectorAll('[role="option"]')].find(b=>b.textContent.includes('开心')).click()`);
  await wait(`document.body.innerText.includes('没有找到匹配的记录') && document.querySelectorAll('[data-journal-entry]').length===0`, 'nonmatching mood');
  check('Unmatched mood filter renders a useful empty state', await evaluate(`document.querySelector('[aria-label="当前筛选条件"]').textContent.includes('开心')`));
  await evaluate(`document.querySelector('button[aria-label="清除心情筛选"]').click()`); await wait(`document.querySelectorAll('[data-journal-entry]').length===2`, 'clear only mood');
  check('Clearing mood preserves the active tag filter', await evaluate(`!!document.querySelector('button[aria-label="清除标签筛选"]') && !document.querySelector('button[aria-label="清除心情筛选"]')`));
  check('Sidebar, cards and filter headings have no tag hashtag prefix', await evaluate(`![...document.querySelectorAll('aside [class*="tagCloud"], [data-journal-entry] [class*="tags"], [class*="listHeading"]')].some(e=>e.textContent.includes('#'))`));
  await clickText('管理常用'); await setValue('input[aria-label="新的常用标签"]', '毕业计划'); await clickText('添加', `document.querySelector('dialog[open]')`); await clickText('保存常用标签', `document.querySelector('dialog[open]')`); await wait(`!document.querySelector('dialog[open]')`, 'tag preferences');
  check('Favorite tags persist separately from entry tags', service.preferences(user.id).favoriteTags.includes('毕业计划'));
  await clickText('随手记'); await wait(`!!document.querySelector('textarea[aria-label="随手记正文"]')`, 'quick capture');
  await setValue('textarea[aria-label="随手记正文"]', '午后的灵感'); await clickText('保存随手记'); await wait(`document.body.innerText.includes('午后的灵感') && !document.querySelector('textarea[aria-label="随手记正文"]').value`, 'quick note save');
  check('Quick capture saves a genuine note without mandatory title', service.list(user.id, { kind: 'note' }).items[0]?.content === '午后的灵感');
  await clickText('回顾时间线'); await wait(`document.querySelectorAll('[data-journal-entry]').length===3`, 'timeline');
  check('Timeline combines diaries and notes in dated groups', await evaluate(`!!document.querySelector('[class*="timeline"] [class*="groupDate"]')`));
  await openReader('此刻的想法'); await clickText('移入回收站', `document.querySelector('dialog[open]')`); await clickText('确认移入回收站', `document.querySelector('dialog[open]:last-of-type')`); await wait(`!document.querySelector('dialog[open]')`, 'delete note');
  check('Soft delete removes from normal browsing', service.list(user.id, {}).items.length === 2);
  await evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent.startsWith('回收站')).click()`); await wait(`document.querySelectorAll('[data-journal-entry]').length===1`, 'trash');
  await openReader('此刻的想法'); await clickText('恢复记录', `document.querySelector('dialog[open]')`); await clickText('确认恢复', `document.querySelector('dialog[open]:last-of-type')`); await wait(`!document.querySelector('dialog[open]')`, 'restore note');
  check('Restore returns record to all current views', service.list(user.id, {}).items.length === 3);
  await clickText('回顾时间线'); await resize(390, 844); await wait(`document.querySelectorAll('[data-journal-entry]').length===3`, 'mobile timeline');
  const longTag = 'x'.repeat(50); const prefs = service.preferences(user.id);
  service.setPreferences(user.id, { expectedVersion: prefs.version, favoriteTags: [...prefs.favoriteTags, longTag] });
  await signalChange(peer.id); await sleep(150);
  check('Change signals from another account never refresh private journal state', !await evaluate(`document.body.innerText.includes(${JSON.stringify(longTag)})`));
  await signalChange();
  await wait(`[...document.querySelectorAll('aside[aria-label="日记筛选与统计"] button')].some(button=>button.textContent.startsWith(${JSON.stringify(longTag)}))`, 'long tag loaded');
  await evaluate(`document.querySelector('button[class*="mobileFilters"]').click(); [...document.querySelectorAll('aside[aria-label="日记筛选与统计"] button')].find(button=>button.textContent.startsWith(${JSON.stringify(longTag)})).click()`);
  await wait(`document.querySelector('[aria-label="当前筛选条件"]').textContent.includes(${JSON.stringify(longTag)}) && document.body.innerText.includes('没有找到匹配的记录')`, 'long tag filter');
  check('Maximum-length custom tags fit mobile filtering and headings', await evaluate(`document.documentElement.scrollWidth<=innerWidth+1`));
  await clickText('回顾时间线'); await evaluate(`document.querySelector('button[class*="mobileFilters"]').click()`); await wait(`document.querySelectorAll('[data-journal-entry]').length===3`, 'mobile timeline restored');
  check('Mobile page has no horizontal overflow', await evaluate(`document.documentElement.scrollWidth<=innerWidth+1`)); await screenshot('mobile');
  await clickText('写日记'); await clickText('分屏', `document.querySelector('dialog[open]')`);
  await screenshot('mobile-editor');
  const mobileEditor = await evaluate(`(() => { const dialog=document.querySelector('dialog[open]'); const bounds=dialog.getBoundingClientRect(); return { viewport:innerWidth,width:bounds.width,scroll:dialog.scrollWidth,client:dialog.clientWidth,overflow:[...dialog.querySelectorAll('*')].filter(e=>e.getBoundingClientRect().right>bounds.right).map(e=>({tag:e.tagName,cls:e.className,width:e.getBoundingClientRect().width,text:e.textContent.slice(0,30)})) }; })()`);
  if (mobileEditor.scroll > mobileEditor.client + 1) console.error('Mobile overflow:', mobileEditor);
  check('Mobile editor and split preview fit viewport', mobileEditor.width <= mobileEditor.viewport && mobileEditor.scroll <= mobileEditor.client + 1);
  await setValue('textarea[aria-label="日记正文"]', '切换账号时应清除的草稿'); await clickText('保留草稿并关闭', `document.querySelector('dialog[open]')`);
  await evaluate(`(() => { window.__peerMessages=[]; window.__peerChannel=new BroadcastChannel('orulink:access-token'); window.__peerChannel.onmessage=event=>window.__peerMessages.push(event.data); window.__peerChannel.postMessage({token:${JSON.stringify(peerToken.accessToken)},expiresAt:${peerToken.accessExpiresAt}}); })()`);
  await wait(`!document.querySelector('[data-journal-workspace]')`, 'cross-tab identity replacement');
  check('Cross-tab account replacement clears private UI, drafts and Blob URLs', await evaluate(`![...Array(sessionStorage.length)].some((_,n)=>sessionStorage.key(n).startsWith('orulink:journal:draft:')) && window.__journalUrls.size===0`));
  check('Old tab does not broadcast a logout to the newly signed-in peer', await evaluate('window.__peerMessages.length===0'));
  await evaluate('window.__peerChannel.close()'); await send('Page.reload'); await wait(`!!document.querySelector('[data-journal-entry]')`, 'fresh session after peer change');
  await clickText('写日记'); await setValue('textarea[aria-label="日记正文"]', '不能因刷新令牌写入另一账号');
  await evaluate(`window.__refreshSessionOverride=${JSON.stringify(peerSession)}; window.__expireNextJournalCreate=true;`);
  await clickText('保存记录', `document.querySelector('dialog[open]')`); await wait(`!document.querySelector('[data-journal-workspace]')`, 'cross-account cookie refresh');
  check('Expired-write retry never copies diary text into another cookie account', service.list(peer.id, {}).items.length===0 && service.list(user.id, {}).items.length===3);
  await send('Page.reload'); await wait(`!!document.querySelector('[data-journal-entry]')`, 'session restored after refresh refusal');
  // Remove only disposable probes from this self-owned memory DB before visual capture.
  for (const probe of service.list(user.id, {}).items) db.prepare('DELETE FROM journal_entries WHERE id=?').run(probe.id);
  const samplePreferences = service.preferences(user.id);
  service.setPreferences(user.id, { expectedVersion: samplePreferences.version, favoriteTags: [] });
  const { seedJournalShowcase } = await import('./seed-journal-showcase.mjs');
  const seeded = await seedJournalShowcase(service, user.id); const repeated = await seedJournalShowcase(service, user.id);
  check('Showcase seed creates 12 real entries and is safe to repeat', seeded.created===12 && repeated.created===0 && repeated.skipped===12);
  check('Five showcase records reference authenticated image covers', service.list(user.id, { tag: '示例存档' }).items.filter(entry=>entry.coverMediaId).length===5);
  await resize(1440); await signalChange();
  await wait(`!!document.querySelector('[data-journal-entry] img[src^="blob:"]') && document.body.innerText.includes('把普通的一天收好')`, 'showcase covers');
  if (process.env.JOURNAL_READABILITY_QA === '1') {
    await clickText('回顾时间线'); await wait(`document.querySelectorAll('[data-journal-entry]').length===12`, 'reading layout matrix');
    for (const width of [1920, 1440, 1180, 1024, 900, 768, 390, 320]) {
      await resize(width, width<=520 ? 844 : 1000); await sleep(200);
      const layout = await evaluate(`(() => {
        const cards=[...document.querySelectorAll('[data-journal-entry]')], box=element=>{const r=element.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,width:r.width};};
        const meta=cards[0].querySelector('[data-journal-meta]');
        return {width:innerWidth,scroll:document.documentElement.scrollWidth,groupSize:parseFloat(getComputedStyle(document.querySelector('[class*="groupDate"]')).fontSize),
          facts:cards.flatMap(card=>[...card.querySelectorAll('[data-journal-fact]')].map(fact=>({size:parseFloat(getComputedStyle(fact.querySelector('[class*="factValue"]')).fontSize),color:getComputedStyle(fact.querySelector('[class*="factValue"]')).color,background:getComputedStyle(fact).backgroundColor}))),
          cards:cards.map(card=>({bounds:box(card),meta:box(card.querySelector('[data-journal-meta]')),cover:card.querySelector('[class*="coverButton"]') ? box(card.querySelector('[class*="coverButton"]')) : null})),
          dateSize:parseFloat(getComputedStyle(meta.querySelector('[data-journal-date]')).fontSize)};
      })()`);
      readingLayouts.push(layout);
      check(`Reading layout ${width}px preserves readable metadata and contains every record`, layout.scroll<=width+1 && layout.dateSize>=14 && layout.groupSize>=17 && layout.facts.every(fact=>fact.size>=14 && contrast(fact.color,fact.background)>=4.5) && layout.cards.every(card=>card.bounds.left>=-1 && card.bounds.right<=width+1 && card.meta.right<=card.bounds.right+1));
      if (width<=520) check(`Reading layout ${width}px puts the human context before the cover photo`, layout.cards.filter(card=>card.cover).every(card=>card.meta.top<card.cover.top));
      if ([1920,1180,390,320].includes(width)) await screenshot(`reading-${width}`);
    }
    await resize(1440); await clickText('日历日记'); await wait(`document.body.innerText.includes('把普通的一天收好')`, 'calendar restored after layout matrix');
  }
  await sleep(250); await screenshot('showcase-desktop');
  const showcaseWeekCount=service.list(user.id,{...journalWeekRange(),kind:'diary'}).items.length;
  await clickText('本周'); await wait(`document.querySelector('[class*="listHeading"]').textContent.includes('周一至周日') && document.querySelectorAll('[data-journal-entry]').length===${showcaseWeekCount}`, 'showcase week');
  check('Weekly archive keeps the visible interval consistent with backend results', service.list(user.id, {...journalWeekRange(),kind:'diary'}).items.length===await evaluate(`document.querySelectorAll('[data-journal-entry]').length`));
  await sleep(250); await screenshot('showcase-week'); await clickText('本月');
  await wait(`document.body.innerText.includes('把普通的一天收好')`, 'month restored');
  await openReader('把普通的一天收好'); await clickText('移入回收站', `document.querySelector('dialog[open]')`); await clickText('确认移入回收站', `document.querySelector('dialog[open]:last-of-type')`);
  await wait(`!document.querySelector('dialog[open]') && ![...document.querySelectorAll('[data-journal-entry] h3')].some(e=>e.textContent==='把普通的一天收好')`, 'showcase deletion sync');
  await evaluate(`document.querySelector('button[aria-label="回收站"]').click()`); await wait(`document.querySelector('[data-journal-workspace]').dataset.view==='trash' && document.querySelectorAll('[data-journal-entry]').length===1`, 'showcase recycle bin');
  check('Recycle bin card opens its own styled view without quota or footer clutter', await evaluate(`document.querySelector('button[aria-label="回收站"]').getAttribute('aria-pressed')==='true' && !!document.querySelector('[class*="trashHeading"]') && !document.querySelector('[data-app-footer]')`));
  await evaluate(`const rail=document.querySelector('aside[aria-label="日记筛选与统计"]');rail.scrollTop=rail.scrollHeight;`); await sleep(250); await screenshot('showcase-trash');
  await openReader('把普通的一天收好'); await clickText('恢复记录', `document.querySelector('dialog[open]')`); await clickText('确认恢复', `document.querySelector('dialog[open]:last-of-type')`);
  await wait(`!document.querySelector('dialog[open]') && document.body.innerText.includes('回收站是空的')`, 'showcase restore sync');
  check('Restoring a record updates recycle bin and statistics without a refresh button', service.list(user.id,{}).items.length===12 && await evaluate(`document.querySelectorAll('[data-journal-entry]').length===0`));
  await clickText('返回日记'); await wait(`document.body.innerText.includes('把普通的一天收好')`, 'back to archive');
  await evaluate(`document.querySelector('aside[aria-label="日记筛选与统计"]').scrollTop=0`);
  await openReader('把普通的一天收好'); await clickText('编辑记录', `document.querySelector('dialog[open]')`);
  await wait(`!!document.querySelector('dialog[open] img[src^="blob:"]')`, 'showcase editor image');
  await sleep(250);
  check('Desktop editor keeps its save controls inside the viewport', await evaluate(`(() => {const d=document.querySelector('dialog[open]');const f=d.querySelector('[class*="editorFooter"]').getBoundingClientRect();return f.top>=0 && f.bottom<=innerHeight && d.getBoundingClientRect().width<=innerWidth;})()`));
  check('Writing pane expands modestly while date and time controls remain readable', await evaluate(`(() => {const d=document.querySelector('dialog[open]'),a=d.querySelector('[class*="editorAside"]'),w=d.querySelector('[class*="writingPane"]'),date=d.querySelector('button[aria-label="日期"]'),time=d.querySelector('button[aria-label="选择小时"]');return a.getBoundingClientRect().width===320 && w.getBoundingClientRect().width>a.getBoundingClientRect().width && date.getBoundingClientRect().width>a.clientWidth*.7 && parseFloat(getComputedStyle(date).fontSize)>=15 && parseFloat(getComputedStyle(time).fontSize)>=15;})()`));
  await screenshot('showcase-editor'); await closeDialog();
  await clickText('写日记'); await setValue('textarea[aria-label="日记正文"]', '退出时应清除的草稿'); await clickText('保留草稿并关闭', `document.querySelector('dialog[open]')`);
  await evaluate(`document.querySelector('summary[aria-label="打开个人菜单"]').click()`); await clickText('退出登录'); await wait(`!document.querySelector('[data-journal-workspace]')`, 'logout');
  check('Logout clears drafts and revokes all private image Blob URLs', await evaluate(`![...Array(sessionStorage.length)].some((_,n)=>sessionStorage.key(n).startsWith('orulink:journal:draft:')) && window.__journalUrls.size===0`));
  check('No unhandled browser exceptions', exceptions.length === 0);
  writeFileSync(join(output, 'report.json'), JSON.stringify({ checks, count: checks.length, elapsedMs: Date.now() - startedAt, database: 'isolated :memory:', readingLayouts, exceptions }, null, 2));
  console.log(`PASS ${checks.length} journal browser checks; report/screenshots: ${output}`);
} catch (error) {
  console.error(`FAIL phase=${phase}`, error);
  throw error;
} finally {
  clearTimeout(watchdog); socket?.close(); stopBrowser();
  for (const task of tasks.values()) clearTimeout(task.timer);
  if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  if (vite) await vite.close(); db?.close();
  try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
  catch { console.warn('Browser profile cleanup deferred by Windows file lock (owned process tree stopped).'); }
}
