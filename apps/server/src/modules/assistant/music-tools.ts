import { z } from '@orulink/shared';
import { ApiError } from '../../lib/http.js';
import type { BusinessToolRegistry, ToolContext } from './tools.js';

export const MUSIC_CATEGORIES = ['happy', 'relaxing', 'playful', 'celebration', 'game'] as const;
export type MusicCategory = (typeof MUSIC_CATEGORIES)[number];
export type MusicKind = 'music' | 'effect';
export interface MusicCatalogArgs { q?: string; category?: MusicCategory; kind?: MusicKind; }
export interface MusicPlayArgs { trackId?: string; category?: MusicCategory; kind?: MusicKind; }

/** The device adapter owns current grant checks, real playback and SDK receipts. */
export interface MusicToolPort {
  catalog(ctx: ToolContext, args: MusicCatalogArgs): unknown;
  play(ctx: ToolContext, args: MusicPlayArgs): Promise<unknown>;
  next(ctx: ToolContext): Promise<unknown>;
  stop(ctx: ToolContext): Promise<unknown>;
  status(ctx: ToolContext): unknown;
}

export function registerMusicTools(registry: BusinessToolRegistry) {
  const category = z.enum(MUSIC_CATEGORIES).optional(), kind = z.enum(['music', 'effect']).optional();
  const empty = z.object({}).strict();
  const port = () => {
    if (!registry.music) throw new ApiError('INTERNAL_ERROR', { status: 503, message: '机器人音乐服务尚未配置，当前无法播放音乐或音效' });
    return registry.music;
  };
  registry.add({ name: 'music.list', module: 'devices', mode: 'read',
    description: '查询机器人真实内置曲库和音效。按名称或分类查找，只能使用实际返回的 trackId；没有的歌曲不能假装可播放。',
    schema: z.object({ q: z.string().trim().min(1).max(100).optional(), category, kind }).strict(),
    read: (ctx, args) => port().catalog(ctx, args),
  });
  registry.add({ name: 'music.status', module: 'devices', mode: 'read',
    description: '查询当前机器人音乐播放计划、曲目和真实执行状态。准备或排队不等于已经播放完成。',
    schema: empty, read: ctx => port().status(ctx),
  });
  // Explicit, reversible playback requests use read dispatch to avoid the DB draft lifecycle.
  // The adapter queues playback; only a subsequent SDK receipt can confirm execution.
  registry.add({ name: 'music.play', module: 'devices', mode: 'read', effects: 'device',
    description: '按用户明确要求给机器人安排一段内置音乐或音效播放。每个语音回合只选一段，不支持自动连播。指定歌曲先查曲库；随便放一首可省略参数自动选曲。返回 preparing/queued 时只说准备播放，不能说已播放完成。',
    schema: z.object({ trackId: z.string().trim().regex(/^[a-z0-9_-]+$/).max(96).optional(), category, kind }).strict(),
    read: (ctx, args) => port().play(ctx, args),
  });
  registry.add({ name: 'music.next', module: 'devices', mode: 'read', effects: 'device',
    description: '用户要求换一首、再来一首或下一首时，给机器人安排下一首真实内置曲目。以返回的曲名答复，排队不代表已播放完成。',
    schema: empty, read: ctx => port().next(ctx),
  });
  registry.add({ name: 'music.stop', module: 'devices', mode: 'read', effects: 'device',
    description: '用户明确要求停止音乐时停止当前机器人音乐计划。只影响音乐，不取消提醒或其他设备操作；按实际返回状态答复。',
    schema: empty, read: ctx => port().stop(ctx),
  });
}
