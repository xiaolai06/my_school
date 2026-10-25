import { useEffect, useRef, useState } from 'react';
import type { DeviceCommand, DeviceStatus } from '@orulink/shared';
import { commandResourcesReleased } from '@orulink/shared';
import { apiRequest, ApiRequestError } from '@/lib/http';

export type RobotControl = {
  type: 'behavior.play' | 'motion.play' | 'expression.set';
  payload: unknown;
  label: string;
};
type Intent = RobotControl & {
  key: string;
  deviceSessionId: string;
  epoch: string | null;
  workerGeneration: string | null;
};
export const activeCommandStates = new Set(['queued', 'accepted', 'running', 'cancel_requested']);
const terminalStates = new Set(['succeeded', 'failed', 'cancelled', 'expired']);
const settledCommand = (value: DeviceCommand) => terminalStates.has(value.state) || commandResourcesReleased(value);
export const interruptibleCommand = (value: DeviceCommand) =>
  ['behavior.play', 'motion.play', 'expression.set'].includes(value.type);

const pause = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  signal.throwIfAborted();
  const abort = () => { window.clearTimeout(timer); reject(signal.reason); };
  const timer = window.setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
  signal.addEventListener('abort', abort, { once: true });
});

export function useRobotControls({ userId, status, commands, onCommand, onRefresh }: {
  userId?: string;
  status: DeviceStatus | null;
  commands: DeviceCommand[];
  onCommand: (value: DeviceCommand) => void;
  onRefresh: () => void;
}) {
  const current = useRef({ status, commands, onCommand, onRefresh });
  current.current = { status, commands, onCommand, onRefresh };
  const lifetime = useRef(new AbortController());
  const desired = useRef<Intent | 'stop' | null>(null);
  const runner = useRef(false);
  const uncertain = useRef<Intent | null>(null);
  const tracked = useRef(new Map<string, DeviceCommand>());
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [selected, setSelected] = useState('');
  const [commandId, setCommandId] = useState<string | null>(null);
  const [needsConfirmation, setNeedsConfirmation] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    runner.current = false; desired.current = null; uncertain.current = null; tracked.current.clear();
    setBusy(false); setNotice(''); setError(''); setSelected(''); setCommandId(null); setNeedsConfirmation(false);
    return () => { controller.abort(); };
  }, [userId, status?.deviceSessionId, status?.robot.connectionEpoch, status?.application.workerGeneration]);

  const remember = (value: DeviceCommand, signal: AbortSignal) => {
    signal.throwIfAborted();
    const prior = tracked.current.get(value.id);
    if (!prior || prior.version <= value.version) tracked.current.set(value.id, value);
    current.current.onCommand(value);
  };
  const getCommand = async (id: string, signal: AbortSignal) => {
    const value = await apiRequest<DeviceCommand>(`/api/v1/device-commands/${encodeURIComponent(id)}`, { signal });
    remember(value, signal);
    return value;
  };

  const stopExisting = async (signal: AbortSignal) => {
    const values = new Map(current.current.commands.map(value => [value.id, value]));
    for (const value of tracked.current.values()) {
      const prior = values.get(value.id);
      if (!prior || prior.version < value.version) values.set(value.id, value);
    }
    const pending = [...values.values()].filter(value => value.deviceSessionId === current.current.status?.deviceSessionId
      && !settledCommand(value));
    if (pending.some(value => !interruptibleCommand(value))) throw new Error('请先结束拍照、录音或声音回放，再切换基础动作。');
    for (const previous of pending) {
      let value = await getCommand(previous.id, signal);
      if (settledCommand(value)) continue;
      if (value.state === 'unknown') throw new Error('上一动作结果未知，请重启校园应用确认设备占用已释放后再操作。');
      let requested = false;
      for (let attempt = 0; attempt < 3 && !requested; attempt += 1) {
        try {
          value = await apiRequest<DeviceCommand>(`/api/v1/device-commands/${encodeURIComponent(value.id)}/cancel`, {
            method: 'POST', body: { expectedVersion: value.version }, signal,
            headers: { 'Idempotency-Key': `robot_stop_${value.id}_${value.version}` },
          });
          remember(value, signal); requested = true;
        } catch (cause) {
          if (!(cause instanceof ApiRequestError) || cause.status !== 409) throw cause;
          value = await getCommand(previous.id, signal);
          if (settledCommand(value)) { requested = true; break; }
        }
      }
      if (!requested) throw new Error('动作状态变化较快，请再点一次停止或切换。');
      const deadline = Date.now() + 12000;
      while (!settledCommand(value)) {
        if (Date.now() >= deadline) throw new Error('尚未确认上一动作停止，新的动作未发送。请检查设备连接后重试停止。');
        await pause(500, signal);
        value = await getCommand(previous.id, signal);
      }
    }
  };

  const run = async () => {
    if (runner.current) return;
    const controller = lifetime.current, signal = controller.signal;
    runner.current = true; setBusy(true); setError('');
    try {
      while (desired.current) {
        await stopExisting(signal);
        signal.throwIfAborted();
        // Clicks made while cancellation is in flight overwrite this target.
        // Intermediate directions never become an unbounded action queue.
        const next = desired.current;
        desired.current = null;
        if (!next) break;
        if (next === 'stop') { setNotice('当前基础动作已结束。'); setSelected(''); setCommandId(null); continue; }
        const device = current.current.status;
        if (!device || device.stale || device.deviceSessionId !== next.deviceSessionId
          || device.robot.connectionEpoch !== next.epoch || device.application.workerGeneration !== next.workerGeneration
          || device.robot.state !== 'connected' || device.application.state !== 'ready') {
          throw new Error('机器人连接或应用发生变化，请刷新状态后再操作。');
        }
        setNotice(`收到，正在提交「${next.label}」。`);
        try {
          const value = await apiRequest<DeviceCommand>('/api/v1/devices/commands', {
            method: 'POST', body: { deviceSessionId: next.deviceSessionId, type: next.type, payload: next.payload },
            signal, headers: { 'Idempotency-Key': next.key },
          });
          remember(value, signal);
          uncertain.current = null; setNeedsConfirmation(false); setCommandId(value.id);
          if (!desired.current) setNotice('');
          current.current.onRefresh();
        } catch (cause) {
          if (!signal.aborted && (!(cause instanceof ApiRequestError) || cause.status === 0 || cause.status >= 500)) {
            uncertain.current = next; setNeedsConfirmation(true);
          }
          throw cause;
        }
      }
    } catch (cause) {
      if (!signal.aborted && controller === lifetime.current) {
        desired.current = null;
        setNotice(''); setError(cause instanceof Error ? cause.message : '操作结果待确认，请检查连接。');
        current.current.onRefresh();
      }
    } finally {
      if (controller === lifetime.current) { runner.current = false; setBusy(false); }
    }
  };

  const choose = (control: RobotControl) => {
    const device = current.current.status;
    if (!device?.deviceSessionId || uncertain.current) return;
    desired.current = { ...control, key: `robot_control_${crypto.randomUUID()}`, deviceSessionId: device.deviceSessionId,
      epoch: device.robot.connectionEpoch, workerGeneration: device.application.workerGeneration };
    setSelected(control.label); setError('');
    setNotice(`收到，准备${control.label}；正在执行的基础动作会先停止。`);
    void run();
  };
  const stop = () => {
    if (uncertain.current) { setError('先确认原动作的发送结果，再请求停止。'); return; }
    desired.current = 'stop'; setNotice('正在请求停止，等待机器人确认。'); setError(''); void run();
  };
  const confirm = async () => {
    const request = uncertain.current;
    if (!request || runner.current) return;
    const controller = lifetime.current;
    runner.current = true; setBusy(true); setError(''); setNotice('正在查询原动作的提交结果…');
    try {
      // Same key and exact body recover a lost response without replaying it.
      const value = await apiRequest<DeviceCommand>('/api/v1/devices/commands', {
        method: 'POST', body: { deviceSessionId: request.deviceSessionId, type: request.type, payload: request.payload },
        signal: controller.signal, headers: { 'Idempotency-Key': request.key },
      });
      remember(value, controller.signal);
      uncertain.current = null; setNeedsConfirmation(false); setCommandId(value.id); setNotice('');
      current.current.onRefresh();
    } catch (cause) {
      if (!controller.signal.aborted) { setNotice(''); setError(cause instanceof Error ? cause.message : '原动作结果仍待确认。'); }
    } finally {
      if (controller === lifetime.current) { runner.current = false; setBusy(false); }
    }
  };

  const watchIds = commands.filter(value => value.deviceSessionId === status?.deviceSessionId && activeCommandStates.has(value.state)).map(value => value.id).join(',');
  useEffect(() => {
    if (!watchIds || busy) return;
    const controller = new AbortController(); let timer: number | undefined;
    const poll = async () => {
      try {
        const result = await apiRequest<{ items: DeviceCommand[] }>('/api/v1/device-commands', { signal: controller.signal });
        controller.signal.throwIfAborted();
        for (const value of result.items) current.current.onCommand(value);
      } catch { /* Main page reports connection failures; retain last facts. */ }
      if (!controller.signal.aborted) timer = window.setTimeout(() => void poll(), document.hidden ? 6000 : 1200);
    };
    timer = window.setTimeout(() => void poll(), 300);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [watchIds, busy, userId]);

  return { choose, stop, confirm, busy, notice, error, selected, commandId, needsConfirmation };
}
