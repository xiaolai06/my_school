import { useEffect, useState } from 'react';
import type { DeviceCommand } from '@orulink/shared';
import { apiRequest } from '@/lib/http';
import styles from './DevicePage.module.css';

export type PhotoSelection = { mediaId: string; requestId: string } | null;

export function RobotMediaPanel({ commands, selection, userId, cameraReason, microphoneReason, onCapture, onRecord, onSelect }: {
  commands: DeviceCommand[];
  selection: PhotoSelection;
  userId?: string;
  cameraReason: string;
  microphoneReason: string;
  onCapture: () => void;
  onRecord: () => void;
  onSelect: (mediaId: string | null) => void;
}) {
  const [image, setImage] = useState<{ url: string; userId?: string; requestId: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const shots = commands.filter(command => command.type === 'camera.capture')
    .flatMap(command => command.delivery.mediaIds.map(mediaId => ({ mediaId, command }))).slice(0, 6);
  const latestCapture = commands.find(command => command.type === 'camera.capture');
  const newestShot = shots[0];
  const latestRecording = commands.find(command => command.type === 'microphone.record');
  const selected = shots.find(shot => shot.mediaId === selection?.mediaId);
  const visibleImage = image && image.userId === userId && image.requestId === selection?.requestId ? image.url : null;
  useEffect(() => {
    const controller = new AbortController(); let objectUrl: string | undefined;
    setImage(null); setError(''); setLoading(!!selection);
    if (selection) void apiRequest<Blob>(`/api/v1/device-media/${encodeURIComponent(selection.mediaId)}`, { binary: true, signal: controller.signal })
      .then(blob => {
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob); setImage({ url: objectUrl, userId, requestId: selection.requestId }); setLoading(false);
      }).catch(cause => {
        if (!controller.signal.aborted) { setLoading(false); setError(cause instanceof Error ? cause.message : '照片暂时无法读取，请重试。'); }
      });
    return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [selection?.mediaId, selection?.requestId, userId]);

  const captureMessage = !latestCapture ? '点击拍照后，结果会显示在这里。'
    : latestCapture.delivery.state === 'ready' ? '照片已送达，点击「查看照片」即可在此预览。'
    : latestCapture.state === 'cancel_requested' ? '已请求停止拍照，正在等待设备确认。'
    : latestCapture.state === 'unknown' ? '这次拍照结果待确认，请查看操作记录。'
    : latestCapture.state === 'failed' ? latestCapture.error?.message ?? '这次拍照未完成，请查看操作记录。'
    : latestCapture.state === 'cancelled' ? '本次拍照已取消。'
    : latestCapture.state === 'expired' ? '本次拍照已过期，请重新操作。'
    : latestCapture.execution.state === 'succeeded' ? '设备已拍摄，正在传送照片。' : '正在拍摄并等待照片传回…';

  return <section className={`${styles.panel} ${styles.mediaPanel}`} aria-labelledby="robot-media-heading">
    <div className={styles.panelHeading}><h2 id="robot-media-heading">拍照与录音</h2><span>结果就在这里</span></div>
    <p className={styles.sectionHint}>看一眼机器人眼前的画面，或录一段话交给助手。</p>
    <div className={styles.controlActions}>
      <button disabled={!!cameraReason} title={cameraReason || '拍摄一张照片'} onClick={onCapture}>
        <span className={styles.controlIcon} aria-hidden="true"><svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M8 5l2-2h4l2 2h4v15H4V5z"/><circle cx="12" cy="12" r="4"/></svg></span>
        <strong>拍一张照片</strong><small>{cameraReason || '使用机器人摄像头'}</small>
      </button>
      <button disabled={!!microphoneReason} title={microphoneReason || '录音三秒'} onClick={onRecord}>
        <span className={styles.controlIcon} aria-hidden="true"><svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.6"><rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11v2a7 7 0 0014 0v-2M12 20v3"/></svg></span>
        <strong>录音 3 秒</strong><small>{microphoneReason || '短录音，可转写或回放'}</small>
      </button>
    </div>
    <div className={styles.photoHeading}><h3>照片预览</h3>{selection ? <button onClick={() => onSelect(null)}>关闭照片</button> : <span>点击后读取 · 仅当前账号可查看</span>}</div>
    <div className={styles.photoViewport} data-robot-photo-preview aria-busy={loading}>
      {visibleImage ? <img src={visibleImage} alt="当前账号选择查看的机器人拍摄照片" onError={() => { setImage(null); setError('照片无法显示，请重新读取。'); }}/>
        : <div className={styles.photoPlaceholder}><svg aria-hidden="true" viewBox="0 0 48 48" width="44" height="44" fill="none" stroke="currentColor" strokeWidth="1.5"><rect x="7" y="10" width="34" height="28" rx="5"/><circle cx="17" cy="19" r="3"/><path d="m8 33 10-10 8 8 5-6 10 10"/></svg><strong>{loading ? '正在读取你选择的照片…' : error ? '照片暂时无法显示' : shots.length ? '照片已准备好' : '机器人眼前的画面'}</strong><p role={error ? 'alert' : undefined}>{error || (loading ? '读取完成后会显示在这个位置。' : captureMessage)}</p>{!selection && newestShot ? <button className={styles.primaryButton} onClick={() => onSelect(newestShot.mediaId)}>查看最新照片</button> : null}{error && selection ? <button onClick={() => onSelect(selection.mediaId)}>重新读取照片</button> : null}</div>}
    </div>
    {error && visibleImage ? <p className={styles.error} role="alert">{error}</p> : null}
    <p className={styles.mediaFeedback} role="status">{visibleImage ? selected ? `当前照片：${new Date(selected.command.createdAt).toLocaleString('zh-CN')}` : '正在查看你选择的拍摄照片。' : captureMessage}</p>
    {shots.length > 0 ? <div className={styles.photoChoices} aria-label="选择拍摄照片">{shots.map((shot, index) => <button key={shot.mediaId} aria-pressed={selection?.mediaId === shot.mediaId} onClick={() => onSelect(shot.mediaId)}>{index === 0 ? '最新照片' : `照片 ${index + 1}`}<small>{new Date(shot.command.createdAt).toLocaleTimeString('zh-CN')}</small></button>)}</div> : null}
    {latestRecording ? <p className={styles.small}>最近录音：{latestRecording.delivery.state === 'ready' ? '已送达，可在操作记录中转写、回放或下载。' : latestRecording.state === 'running' || latestRecording.state === 'accepted' ? '正在采集，请稍候。' : latestRecording.state === 'cancelled' ? '已取消。' : latestRecording.state === 'failed' ? '未完成，请查看操作记录。' : '状态待确认，请查看操作记录。'}</p> : null}
    <p className={styles.small}>查看照片会读取本账号的拍摄结果。短录音在你同意后交给配置的识别服务；选择硅基流动时会上传这段录音。连续对话请在语音区单独开启。</p>
  </section>;
}
