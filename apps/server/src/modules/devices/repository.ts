import { readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseAccess } from '../../db/index.js';
import type { CommandDispatch, DeviceCommand, DeviceGrant } from '@orulink/shared';
import { RobotError } from '../../integrations/robot/RobotClient.js';

export const now = () => new Date().toISOString();
export const id = (prefix: string) => `${prefix}_${randomUUID()}`;
export const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function decode<T>(value: string): T {
  try { return JSON.parse(value) as T; }
  catch { throw new RobotError('INTERNAL_ERROR', '存储记录损坏，已拒绝执行', 500); }
}
export interface CommandRow { id: string; user_id: string; auth_session_id: string; idem_key: string; digest: string; dispatch: string; dto: string }
export interface MediaRow { id: string; user_id: string; command_id: string; dto: string; bytes: Uint8Array }

export class RobotRepository {
  constructor(readonly db: DatabaseAccess) {
    db.withTransaction(() => {
      let sql: string;
      try { sql = readFileSync(new URL('../../db/robot.sql', import.meta.url), 'utf8'); }
      catch { throw new Error('Missing robot.sql; build must copy the P1 migration'); }
      db.getDb().exec(sql);
      db.execute('INSERT OR IGNORE INTO schema_migrations VALUES (?, ?)', 'robot-p1-1', now());
    });
  }
  grants(userId: string) { return this.db.getDb().prepare('SELECT dto FROM robot_grants WHERE user_id=?').all(userId).map((r) => decode<DeviceGrant>(r.dto as string)); }
  grant(grantId: string) { const row = this.db.queryOne<{ dto: string; epoch: string }>('SELECT dto, epoch FROM robot_grants WHERE id=?', grantId); return row ? { dto: decode<DeviceGrant>(row.dto), epoch: row.epoch } : undefined; }
  saveGrant(dto: DeviceGrant, epoch: string) {
    this.db.execute('INSERT INTO robot_grants VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET dto=excluded.dto', dto.id, dto.userId, dto.deviceSessionId, epoch, JSON.stringify(dto));
    this.event(dto.userId, 'device.grant.updated', 'grant', dto.id, dto.version);
  }
  command(commandId: string) { return this.db.queryOne<CommandRow>('SELECT * FROM robot_commands WHERE id=?', commandId); }
  byKey(userId: string, key: string) { return this.db.queryOne<CommandRow>('SELECT * FROM robot_commands WHERE user_id=? AND idem_key=?', userId, key); }
  saveCommand(row: CommandRow) { this.db.execute('INSERT INTO robot_commands VALUES (?, ?, ?, ?, ?, ?, ?)', row.id, row.user_id, row.auth_session_id, row.idem_key, row.digest, row.dispatch, row.dto); }
  updateCommand(row: CommandRow, dto: DeviceCommand) {
    const latest = this.command(row.id);
    if (!latest || decode<DeviceCommand>(latest.dto).version !== dto.version) throw new RobotError('VERSION_CONFLICT', '指令记录已变化');
    dto.version += 1; dto.updatedAt = now();
    this.db.execute('UPDATE robot_commands SET dto=? WHERE id=?', JSON.stringify(dto), row.id);
    this.event(row.user_id, 'device.command.updated', 'command', row.id, dto.version);
  }
  event(userId: string, type: string, resourceType: string, resourceId: string, version: number) {
    this.db.execute('INSERT INTO robot_events(user_id, dto) VALUES (?, ?)', userId, JSON.stringify({ contractVersion: 1, eventId: id('evt'), type, occurredAt: now(), resource: { type: resourceType, id: resourceId, version }, change: 'updated' }));
  }
  dispatch(row: CommandRow) { return decode<CommandDispatch>(row.dispatch); }
  dto(row: CommandRow) { return decode<DeviceCommand>(row.dto); }
}
