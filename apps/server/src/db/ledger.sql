-- 本人生活账本；只扩展现有业务库，不建立第二套数据库。
CREATE TABLE IF NOT EXISTS ledger_accounts (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL, opening_balance_minor INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ledger_default_account ON ledger_accounts(owner_id, name);
CREATE TABLE IF NOT EXISTS ledger_shops (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL, description TEXT NOT NULL, kind TEXT NOT NULL,
  color TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ledger_shops_owner ON ledger_shops(owner_id);
CREATE TABLE IF NOT EXISTS ledger_budgets (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL, amount_minor INTEGER NOT NULL CHECK(amount_minor > 0 AND amount_minor <= 100000000),
  start_date TEXT NOT NULL, end_date TEXT NOT NULL, rule TEXT NOT NULL,
  categories TEXT NOT NULL, tags TEXT NOT NULL, scope TEXT NOT NULL,
  shop_id TEXT REFERENCES ledger_shops(id), parent_id TEXT REFERENCES ledger_budgets(id), note TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ledger_budgets_owner ON ledger_budgets(owner_id, start_date, end_date);
CREATE TABLE IF NOT EXISTS ledger_transactions (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES ledger_accounts(id),
  type TEXT NOT NULL CHECK(type IN ('income', 'expense')),
  amount_minor INTEGER NOT NULL CHECK(amount_minor > 0 AND amount_minor <= 100000000),
  currency TEXT NOT NULL DEFAULT 'CNY' CHECK(currency IN ('CNY','USD','EUR','GBP','JPY','HKD','TWD','SGD','AUD')),
  exchange_rate TEXT,
  base_amount_minor INTEGER CHECK(base_amount_minor > 0 AND base_amount_minor <= 100000000),
  occurred_at TEXT NOT NULL, occurred_on TEXT NOT NULL, category TEXT NOT NULL, note TEXT NOT NULL, tags TEXT NOT NULL,
  shop_id TEXT REFERENCES ledger_shops(id), manual_budget_ids TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ledger_transactions_owner_date ON ledger_transactions(owner_id, occurred_on DESC, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_ledger_transactions_shop ON ledger_transactions(owner_id, shop_id, occurred_on);
CREATE TABLE IF NOT EXISTS ledger_idempotency (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key TEXT NOT NULL, fingerprint TEXT NOT NULL, response TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY(owner_id, key)
);
