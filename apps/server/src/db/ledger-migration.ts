import type { DatabaseSync } from 'node:sqlite';

/** 原有 CNY 记录原样保留；只追加原币/汇率/折算列，不重建表、不改版本。 */
export function migrateLedgerCurrency(db: DatabaseSync): void {
  db.exec('BEGIN IMMEDIATE');
  try {
    const columns = new Set(db.prepare('PRAGMA table_info(ledger_transactions)').all().map(row => String(row.name)));
    const definitions = [
      ['currency', "ALTER TABLE ledger_transactions ADD COLUMN currency TEXT NOT NULL DEFAULT 'CNY' CHECK(currency IN ('CNY','USD','EUR','GBP','JPY','HKD','TWD','SGD','AUD'))"],
      ['exchange_rate', 'ALTER TABLE ledger_transactions ADD COLUMN exchange_rate TEXT'],
      ['base_amount_minor', 'ALTER TABLE ledger_transactions ADD COLUMN base_amount_minor INTEGER CHECK(base_amount_minor > 0 AND base_amount_minor <= 100000000)'],
    ] as const;
    for (const [name, sql] of definitions) if (!columns.has(name)) db.exec(sql);
    db.exec("UPDATE ledger_transactions SET base_amount_minor=amount_minor WHERE base_amount_minor IS NULL AND currency='CNY'");
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
