/** Offline music tool discovery and adapter contract; no provider or hardware calls. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ASSISTANT_MODULES, z } from '@orulink/shared';
import { lifeModules, lifeMemoryModules, isLifeFollowUp } from '../apps/server/src/modules/assistant/life.ts';
import { chooseModules, loadStarterTools, musicIntent } from '../apps/server/src/modules/assistant/routing.ts';
import { registerMusicTools, MUSIC_CATEGORIES } from '../apps/server/src/modules/assistant/music-tools.ts';
import { functionSchema } from '../apps/server/src/modules/assistant/schema.ts';

function fixture(input, previous = []) {
  const registry = { music: null, tools: new Map(), add(tool) { this.tools.set(tool.name, tool); functionSchema(tool.schema); } };
  registerMusicTools(registry);
  for (const [name, module] of [['devices.status.read','devices'],['devices.command.get','devices'],['devices.command_draft','devices'],['reminders.list','reminders'],['tasks.list','tasks']]) {
    registry.add({ name, module, mode: 'read', description: name, schema: z.object({}).strict() });
  }
  const allowed = new Set(ASSISTANT_MODULES);
  const ctx = { enabledModules: allowed, activeModules: new Set(chooseModules(input, allowed, null, previous)), loadedTools: new Set(), followUp: isLifeFollowUp(input) };
  loadStarterTools(registry, ctx, input);
  return { registry, ctx };
}

test('音乐意图自动发现工具，换曲追问保持设备主题', () => {
  for (const text of ['放首歌','放歌','听歌','来首轻松的','来一首音乐','播放一首歌曲','放个庆祝音效','放点雨声']) {
    const {ctx} = fixture(text);
    assert.ok(ctx.activeModules.has('devices'), text);
    for (const name of ['music.list','music.play','music.status']) assert.ok(ctx.loadedTools.has(name), `${text}: ${name}`);
    assert.ok(lifeMemoryModules(text).has('devices'), text);
  }
  for (const text of ['换一首','再来一首','下一首']) {
    const {ctx} = fixture(text, ['summary','devices']);
    assert.ok(isLifeFollowUp(text));
    assert.ok(ctx.loadedTools.has('context.records'));
    assert.ok(ctx.loadedTools.has('music.next'));
    assert.ok(!ctx.loadedTools.has('music.stop'));
  }
  assert.equal(musicIntent('停止音乐'), 'stop');
  const stop = fixture('把音乐停掉').ctx;
  assert.ok(stop.loadedTools.has('music.stop'));
  assert.ok(!stop.loadedTools.has('music.play'));
  assert.ok(fixture('音乐播放状态').ctx.loadedTools.has('music.status'));
  assert.ok(fixture('有哪些音乐').ctx.loadedTools.has('music.list'));
});

test('普通查询和停止提醒不会自动激活音乐或继承设备隐私', () => {
  for (const text of ['停止提醒','取消提醒','停止','明天有哪些课','今天还有什么任务']) {
    const {ctx} = fixture(text, ['devices']);
    assert.equal(musicIntent(text), null, text);
    assert.ok(!ctx.activeModules.has('devices'), text);
    assert.ok([...ctx.loadedTools].every(name => !name.startsWith('music.')), text);
    assert.ok(!lifeMemoryModules(text, ['devices']).has('devices'), text);
  }
  assert.ok(!lifeModules('另外查英语资料', ['devices']).includes('devices'));
  assert.ok([...fixture('调低设备音量').ctx.loadedTools].every(name => !name.startsWith('music.')));
});

test('严格曲库参数和真实适配器端口，不配置时明确不可用', async () => {
  const {registry, ctx} = fixture('放首歌');
  for (const tool of registry.tools.values()) {
    if (!tool.name.startsWith('music.')) continue;
    assert.equal(tool.module, 'devices');
    assert.equal(tool.mode, 'read');
    assert.throws(() => tool.schema.parse({ invented: true }));
    assert.throws(() => tool.read(ctx, {}), error => error.status === 503 && error.message.includes('尚未配置'));
  }
  const list = registry.tools.get('music.list'), play = registry.tools.get('music.play');
  for (const category of MUSIC_CATEGORIES) assert.equal(play.schema.parse({category}).category, category);
  for (const category of ['rain','sleep','nature']) assert.throws(() => play.schema.parse({category}));
  assert.throws(() => play.schema.parse({trackId:'', kind:'other'}));
  assert.throws(() => play.schema.parse({url:'https://example.com/music.wav'}));
  assert.throws(() => list.schema.parse({q:' '}));
  const calls = [];
  registry.music = {
    catalog(c, args) { calls.push(['list',c,args]); return {items:[{id:'real-track',title:'真实曲目'}]}; },
    status(c) { calls.push(['status',c]); return {state:'queued'}; },
    async play(c, args) { calls.push(['play',c,args]); return {state:'preparing',track:{id:'real-track',title:'真实曲目'}}; },
    async next(c) { calls.push(['next',c]); return {state:'queued'}; },
    async stop(c) { calls.push(['stop',c]); return {state:'stopped'}; },
  };
  assert.equal(list.read(ctx,{q:'真实'}).items[0].title,'真实曲目');
  assert.equal((await play.read(ctx,{trackId:'real-track'})).state,'preparing');
  await registry.tools.get('music.next').read(ctx,{});
  await registry.tools.get('music.stop').read(ctx,{});
  registry.tools.get('music.status').read(ctx,{});
  assert.deepEqual(calls.map(call=>call[0]),['list','play','next','stop','status']);
  assert.ok(calls.every(call=>call[1]===ctx));
  assert.equal(play.effects,'device');
  assert.equal(registry.tools.get('music.next').effects,'device');
  assert.equal(registry.tools.get('music.stop').effects,'device');
});
