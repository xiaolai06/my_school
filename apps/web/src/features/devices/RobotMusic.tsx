import { useEffect, useRef, useState } from 'react';
import type { DeviceStatus } from '@orulink/shared';
import { apiRequest, ApiRequestError } from '@/lib/http';
import styles from './RobotMusic.module.css';
import {useAuth} from '@/features/auth/auth-context';
import {inMusicSection,pickMusicTrack} from './musicSelection';
import {useAccountPreference} from '@/lib/useAccountPreference';
const validFavorites=(v:unknown):v is string[]=>Array.isArray(v)&&v.length<=100&&v.every(id=>typeof id==='string'&&id.length<=100);

type Category = 'happy' | 'relaxing' | 'playful' | 'celebration' | 'game';
type Track = {
  id: string; title: string; kind: 'music' | 'effect'; category: Category;
  durationMs: number; license: string; artist: string; sourceUrl: string; originalTitle: string;
};
type MusicState = {
  state: 'idle' | 'preparing' | 'queued' | 'playing' | 'completed' | 'stopping' | 'stopped' | 'failed' | 'unknown';
  track: Track | null; error: string | null; commandId: string | null;
  mode: 'standalone' | 'voice' | null; updatedAt: string;
};
type Catalog = {
  tracks: Track[]; state: MusicState;
  limits: { maxTrackSeconds: number; voiceInterrupt: boolean };
  categories: { id: Category; label: string }[];
};
const stateLabels: Record<MusicState['state'], string> = {
  idle: '还未播放', preparing: '正在准备', queued: '等待机器人播放', playing: '机器人正在播放',
  completed: '播放已完成', stopping: '正在停止，等待机器人确认', stopped: '已停止',
  failed: '播放未完成', unknown: '播放结果待确认',
};
const activeStates = new Set<MusicState['state']>(['preparing', 'queued', 'playing', 'stopping', 'unknown']);
const seconds = (durationMs: number) => `${new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 }).format(durationMs / 1000)} 秒`;

function unavailableReason(status: DeviceStatus | null): string {
  if (!status || status.stale) return '设备状态尚未确认，请先检查设备连接。';
  if (status.connector.stale || status.connector.state !== 'ready') return '请先启动本机机器人连接服务。';
  if (status.runtime.stale || status.runtime.state !== 'ready') return '机器人运行服务尚未就绪。';
  if (status.robot.stale || status.robot.state !== 'connected' || !status.deviceSessionId) return '请先连接机器人。';
  if (status.application.stale || status.application.state !== 'ready') return '请先启动校园应用，等待应用就绪。';
  if (status.grant.state !== 'authorized' || !status.grant.scopes.includes('robot.audio')) return '本账号尚未获得机器人声音播放授权，请在设备管理中授权。';
  if (!status.capabilities.some(value => value.name === 'audio.play' && ['advertised', 'verified'].includes(value.state))) return '当前设备尚未确认声音播放能力。';
  return '';
}

export function RobotMusic({ status, onRefresh }: { status: DeviceStatus | null; onRefresh?: () => void }) {
  const {user}=useAuth();
  const [favorites,saveFavorites]=useAccountPreference<string[]>('orulink.music.favorites.v1.'+(user?.id??'preview'),[],validFavorites);
  const [favoriteOnly,setFavoriteOnly]=useState(false);
  const [section,setSection]=useState<'music'|'game'|'effect'>('music');
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [category, setCategory] = useState<Category | ''>('');
  const [kind, setKind] = useState<Track['kind']>('music');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pollError, setPollError] = useState('');
  const [uncertain, setUncertain] = useState(false);
  const lifetime = useRef(new AbortController());
  const lock = useRef(false);
  const played=useRef<string[]>([]);
  const mutationVersion = useRef(0);
  const request = useRef<{ key: string; action: 'play' | 'next' | 'stop'; previous: MusicState | null } | null>(null);
  const refresh = useRef<() => void>(() => {});

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    lock.current = false;
    let timer: number | undefined, polling = false, repoll = false;
    async function poll() {
      if (controller.signal.aborted) return;
      if (polling) { repoll = true; return; }
      polling = true;
      window.clearTimeout(timer);
      const version = mutationVersion.current;
      try {
        const result = await apiRequest<Catalog>('/api/v1/robot/music', { signal: controller.signal });
        if (controller.signal.aborted || version !== mutationVersion.current || lock.current) return;
        setCatalog(previous => !previous || result.state.updatedAt >= previous.state.updatedAt ? result : { ...result, state: previous.state });
        setPollError('');
        const pending = request.current;
        if (pending) {
          const changed = result.state.commandId !== pending.previous?.commandId || result.state.updatedAt > (pending.previous?.updatedAt ?? '');
          const resolved = pending.action === 'stop'
            ? ['stopped', 'completed', 'failed', 'idle'].includes(result.state.state)
            : changed && result.state.state !== 'unknown';
          if (resolved) { request.current = null; setUncertain(false); setError(''); }
        }
      } catch (cause) {
        if (!controller.signal.aborted) setPollError(cause instanceof Error ? cause.message : '音乐状态暂时无法读取。');
      } finally {
        polling = false;
        if (!controller.signal.aborted) {
          const delay = repoll ? 0 : document.hidden ? 5000 : 1000;
          repoll = false;
          timer = window.setTimeout(() => void poll(), delay);
        }
      }
    }
    refresh.current = () => { void poll(); };
    void poll();
    return () => { controller.abort(); window.clearTimeout(timer); refresh.current = () => {}; };
  }, []);

  const current = catalog?.state;
  const reason = unavailableReason(status);
  const isActive = !!current && activeStates.has(current.state);
  const blocked = busy || uncertain || !!pollError || !catalog || !!reason || current?.state === 'unknown' || current?.state === 'stopping';
  const tracks = catalog?.tracks.filter(track => inMusicSection(track,section) && (!category || track.category === category) && (!favoriteOnly || favorites.includes(track.id))).sort((a,b)=>Number(b.durationMs>=10000)-Number(a.durationMs>=10000)) ?? [];
  const stopAvailable = isActive && current?.state !== 'stopping' && current?.state !== 'unknown' && !busy && !reason;

  async function act(action: 'play' | 'next' | 'stop', trackId?: string) {
    if (lock.current || (action === 'stop' ? !stopAvailable : blocked)) return;
    const controller = lifetime.current;
    lock.current = true;
    mutationVersion.current += 1;
    setBusy(true); setError('');
    // This intent keeps its identity until its response or a later read confirms the outcome.
    const intent = { key: `robot_music_${crypto.randomUUID()}`, action, previous: current ?? null };
    request.current = intent;
    const endpoint = action==='stop'?'stop':'play';
    const chosen = trackId ?? pickMusicTrack(tracks,played.current,current?.track?.id)?.id;
    const selectedCategory = section==='game'?'game':category;
    const body = action === 'stop' ? {} :  { deviceSessionId: status!.deviceSessionId, ...(chosen ? { trackId:chosen } : { kind, ...(selectedCategory ? { category:selectedCategory } : {}) }) };
    try {
      const result = await apiRequest<MusicState>(`/api/v1/robot/music/${endpoint}`, {
        method: 'POST', body, headers: { 'Idempotency-Key': intent.key }, signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setCatalog(previous => previous && result.updatedAt >= previous.state.updatedAt ? { ...previous, state: result } : previous);
      if(result.track&&action!=='stop'){if(played.current.filter(id=>tracks.some(v=>v.id===id)).length>=tracks.length)played.current=[];played.current=[...played.current.filter(id=>id!==result.track!.id),result.track.id];}
      request.current = null; setUncertain(false);
      onRefresh?.();
    } catch (cause) {
      if (controller.signal.aborted) return;
      const unknownOutcome = !(cause instanceof ApiRequestError) || cause.status === 0 || cause.status >= 500 || cause.code === 'INTERNAL_ERROR';
      setUncertain(unknownOutcome);
      if (!unknownOutcome) request.current = null;
      setError(unknownOutcome ? '发送结果尚未确认，正在读取机器人状态。请先确认原操作结果。' : cause.message);
    } finally {
      if (!controller.signal.aborted) { lock.current = false; setBusy(false); refresh.current(); }
    }
  }

  return <section className={styles.panel} aria-label="机器人音乐">
    <header className={styles.heading}><div><h2>音乐与音效</h2><p>挑一段喜欢的声音，让机器人播放。</p></div><span className={styles.badge}>机器人扬声器</span></header>
    <div className={styles.current} data-active={current?.state === 'playing'}>
      <span className={styles.musicMark} aria-hidden="true"><svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M9 18V5l11-2v13M9 9l11-2"/><ellipse cx="6" cy="18" rx="3" ry="2"/><ellipse cx="17" cy="16" rx="3" ry="2"/></svg></span>
      <div className={styles.currentCopy}><p role="status" aria-live="polite" aria-atomic="true">{pollError ? '播放状态暂时无法确认' : uncertain ? '正在确认发送结果' : current ? stateLabels[current.state] : '正在读取音乐库'}</p><strong>{current?.track?.title ?? '给今天添一点好心情'}</strong>{current?.track ? <small>{current.track.category==='game'?'游戏提示':current.track.kind==='music'&&current.track.durationMs>=10000?'短音乐':'短音效'} · {seconds(current.track.durationMs)}</small> : <small>选择下方曲目，或随机播放一段</small>}</div>
      <div className={styles.playerActions}><button type="button" disabled={blocked || tracks.length === 0} title={reason || undefined} onClick={() => void act('play')}>{busy ? '正在发送…' : '随机播放'}</button><button type="button" disabled={blocked || !current?.track || tracks.length === 0} onClick={() => void act('next')}>下一首</button><button type="button" className={styles.stop} disabled={!stopAvailable} onClick={() => void act('stop')}>停止播放</button></div>
    </div>
    <p className={styles.hint}>播放时机器人麦克风暂停收音，结束后再继续对话；请使用「停止播放」结束当前声音。</p>
    {reason ? <p className={styles.notice}>{reason}</p> : null}
    {pollError || error || current?.error ? <p className={styles.error} role="alert">{pollError || error || current?.error}</p> : null}
    {uncertain || current?.state === 'unknown' || pollError ? <button type="button" className={styles.refresh} disabled={busy} onClick={() => { refresh.current(); onRefresh?.(); }}>读取最新播放状态</button> : null}
    <div className={styles.filters}><div className={styles.kindTabs} aria-label="声音类型">{([['music','短音乐'],['game','游戏提示'],['effect','互动音效']] as const).map(([id,label])=><button type="button" key={id} aria-pressed={section===id} onClick={()=>{setSection(id);setKind(id==='music'?'music':'effect');setCategory('');}}>{label}</button>)}<button type="button" aria-pressed={favoriteOnly} onClick={()=>setFavoriteOnly(v=>!v)}>我的收藏</button></div><div className={styles.categories} aria-label="声音分类"><button type="button" aria-pressed={!category} onClick={() => setCategory('')}>全部</button>{catalog?.categories.filter(value=>catalog.tracks.some(track=>inMusicSection(track,section)&&track.category===value.id)).map(value => <button type="button" key={value.id} aria-pressed={category === value.id} onClick={() => setCategory(value.id)}>{value.label}</button>)}</div></div>
    <div className={styles.trackGrid}>{tracks.map(track => <article className={styles.track} key={track.id} data-current={current?.track?.id === track.id && isActive}><div className={styles.trackMeta}><span>{catalog?.categories.find(value => value.id === track.category)?.label ?? '互动声音'}</span><span>{seconds(track.durationMs)}</span></div><h3>{track.title}</h3><button type="button" aria-label={(favorites.includes(track.id)?'取消收藏':'收藏')+track.title} aria-pressed={favorites.includes(track.id)} onClick={()=>saveFavorites(favorites.includes(track.id)?favorites.filter(id=>id!==track.id):[...favorites,track.id].slice(-100))}>{favorites.includes(track.id)?'★ 已收藏':'☆ 收藏'}</button><p>{section==='game'?'一段游戏提示':section==='effect'?'一段互动音效':'一段短音乐'}</p><button type="button" disabled={blocked} title={reason || undefined} onClick={() => void act('play', track.id)}>在机器人播放</button><details className={styles.credits}><summary>来源与授权</summary><p>{track.originalTitle} · {track.artist}</p><p>{track.license}</p>{/^https?:\/\//.test(track.sourceUrl) ? <a href={track.sourceUrl} target="_blank" rel="noopener noreferrer">查看原始来源</a> : null}</details></article>)}</div>
    {catalog && tracks.length === 0 ? <p className={styles.empty}>这一分类暂时没有{kind === 'music' ? '短音乐' : '音效'}，可以选择其他分类。</p> : null}
    {catalog ? <p className={styles.footer}>每次播放一段，最长 {catalog.limits.maxTrackSeconds} 秒。来源与授权可在各曲目下查看。</p> : null}
  </section>;
}
