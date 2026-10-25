import { createHash, randomUUID } from 'node:crypto';
import type { SQLInputValue } from 'node:sqlite';
import {
  LEDGER_EXPENSE_CATEGORIES, LEDGER_INCOME_CATEGORIES, SHOP_EXPENSE_CATEGORIES, SHOP_INCOME_CATEGORIES,
  ledgerDay, ledgerBudgetMatches, ledgerBudgetConstraint, ledgerConvertToCny, summarizeLedgerEntries, ledgerEntryInputSchema, ledgerEntryUpdateSchema, ledgerBudgetInputSchema,
  ledgerBudgetUpdateSchema, ledgerShopInputSchema, ledgerShopUpdateSchema,
  type LedgerAccount, type LedgerBudget, type LedgerBudgetInput, type LedgerEntry, type LedgerEntryInput,
  type LedgerEntity, type LedgerFilter, type LedgerPage, type LedgerShop, type LedgerShopInput, type LedgerSummary,
} from '@orulink/shared';
import { defaultDatabase, type DatabaseAccess } from '../../db/index.js';
import { ApiError } from '../../lib/http.js';
import { verifyAccessToken } from '../../lib/jwt.js';

type Row = Record<string, SQLInputValue>;
type BudgetRecord = LedgerEntity & LedgerBudgetInput;
const json = <T>(value: SQLInputValue | undefined): T => {
  try { return JSON.parse(String(value)) as T; }
  catch { throw new ApiError('INTERNAL_ERROR', { message: '账本存储数据无法解析' }); }
};
const stamp = (row: Row): LedgerEntity => ({ id: String(row.id), ownerUserId: String(row.owner_id), version: Number(row.version), createdAt: String(row.created_at), updatedAt: String(row.updated_at) });
const invalid = (message: string): never => { throw new ApiError('VALIDATION_FAILED', { message }); };
const missing = (): never => { throw new ApiError('NOT_FOUND'); };
type JsonValue = null | string | number | boolean | JsonValue[] | { [key: string]: JsonValue };
function canonical(value: unknown): JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)]));
  return invalid('请求内容必须是有效 JSON');
}
function parse<T>(schema: { safeParse(input: unknown): { success: true; data: T } | { success: false; error: { issues: Array<{ path: (string | number)[]; message: string }> } } }, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new ApiError('VALIDATION_FAILED', { message: result.error.issues[0]?.message, fields: Object.fromEntries(result.error.issues.map(issue => [issue.path.join('.'), issue.message])) });
  return result.data;
}
function budgetRow(row: Row): BudgetRecord {
  return { ...stamp(row), name: String(row.name), amountMinor: Number(row.amount_minor), startDate: String(row.start_date), endDate: String(row.end_date),
    rule: row.rule as LedgerBudgetInput['rule'], categories: json(row.categories), tags: json(row.tags), scope: row.scope as LedgerBudgetInput['scope'],
    shopId: row.shop_id ? String(row.shop_id) : null, parentId: row.parent_id ? String(row.parent_id) : null, note: String(row.note) };
}
function entryRow(row: Row): LedgerEntry {
  const currency = (row.currency ?? 'CNY') as LedgerEntry['currency'];
  const base = row.base_amount_minor ?? (currency === 'CNY' ? row.amount_minor : null);
  if (base === null || base === undefined) throw new ApiError('INTERNAL_ERROR', { message: '原币记录缺少折算金额' });
  return { ...stamp(row), type: row.type as 'income' | 'expense', amountMinor: Number(row.amount_minor), currency, exchangeRate: row.exchange_rate ? String(row.exchange_rate) : null, baseAmountMinor: Number(base), accountId: String(row.account_id),
    occurredAt: String(row.occurred_at), occurredOn: String(row.occurred_on), category: row.category as LedgerEntry['category'], note: String(row.note),
    tags: json(row.tags), shopId: row.shop_id ? String(row.shop_id) : null, manualBudgetIds: json(row.manual_budget_ids), budgetIds: [], state: 'active', refundOfId: null, transferId: null };
}

/** 所有网页查询复用同一服务；预算是规则视图，不维护容易失真的“已扣额度”。 */
export class LedgerService {
  constructor(readonly db: DatabaseAccess = defaultDatabase, readonly now: () => number = Date.now) {}
  actor(header: string | undefined): string {
    if (!header?.startsWith('Bearer ')) throw new ApiError('UNAUTHORIZED');
    const token = verifyAccessToken(header.slice(7));
    if (!token.sessionId) throw new ApiError('TOKEN_INVALID');
    const session = this.db.queryOne<{ status: string; revoked_at: string | null; expires_at: string }>(
      'SELECT u.status, s.revoked_at, s.expires_at FROM auth_sessions s JOIN users u ON u.id=s.user_id WHERE s.id=? AND s.user_id=?', token.sessionId, token.sub);
    if (!session || session.revoked_at || session.expires_at <= new Date(this.now()).toISOString()) throw new ApiError('SESSION_REVOKED');
    if (session.status !== 'active') throw new ApiError('FORBIDDEN');
    return token.sub;
  }
  private rows(sql: string, ...params: SQLInputValue[]): Row[] { return this.db.getDb().prepare(sql).all(...params) as Row[]; }
  private owned(table: 'ledger_transactions' | 'ledger_budgets' | 'ledger_shops' | 'ledger_accounts', owner: string, id: string): Row {
    return this.db.queryOne<Row>(`SELECT * FROM ${table} WHERE id=? AND owner_id=?`, id, owner) ?? missing();
  }
  private version(row: Row, expected: number): void {
    if (Number(row.version) !== expected) throw new ApiError('VERSION_CONFLICT');
  }
  /** 幂等结果和业务写入同一 SQLite 事务，重放不会重复记账。 */
  write<T>(owner: string, key: string, operation: string, input: unknown, action: () => T): T {
    if (!/^[A-Za-z0-9._:-]{16,128}$/.test(key)) invalid('写操作必须携带有效 Idempotency-Key');
    const fingerprint = createHash('sha256').update(JSON.stringify([operation, canonical(input)])).digest('hex');
    return this.db.withTransaction(() => {
      const old = this.db.queryOne<{ fingerprint: string; response: string }>('SELECT fingerprint,response FROM ledger_idempotency WHERE owner_id=? AND key=?', owner, key);
      if (old) {
        if (old.fingerprint !== fingerprint) throw new ApiError('IDEMPOTENCY_CONFLICT');
        const cached = json<T>(old.response);
        if (cached && typeof cached === 'object' && 'currency' in cached && cached.currency === 'CNY' && 'type' in cached && (cached.type === 'income' || cached.type === 'expense') && 'amountMinor' in cached && typeof cached.amountMinor === 'number' && !('baseAmountMinor' in cached)) {
          return { ...cached, exchangeRate: null, baseAmountMinor: cached.amountMinor };
        }
        return cached;
      }
      const response = action();
      this.db.execute('INSERT INTO ledger_idempotency VALUES (?,?,?,?,?)', owner, key, fingerprint, JSON.stringify(response), new Date(this.now()).toISOString());
      return response;
    });
  }
  private allBudgets(owner: string): BudgetRecord[] {
    return this.rows('SELECT * FROM ledger_budgets WHERE owner_id=? ORDER BY created_at,id', owner).map(budgetRow);
  }
  private budgetMap(owner: string): Map<string, BudgetRecord> { return new Map(this.allBudgets(owner).map(b => [b.id, b])); }
  matches(entry: LedgerEntry, budget: BudgetRecord, map: Map<string, BudgetRecord>): boolean {
    return ledgerBudgetMatches(entry, budget, map);
  }
  private decorate(entry: LedgerEntry, map: Map<string, BudgetRecord>): LedgerEntry {
    return { ...entry, budgetIds: [...map.values()].filter(budget => this.matches(entry, budget, map)).map(b => b.id) };
  }
  private entriesBetween(owner: string, start: string, end: string): LedgerEntry[] {
    return this.rows('SELECT * FROM ledger_transactions WHERE owner_id=? AND occurred_on>=? AND occurred_on<=? ORDER BY occurred_at DESC,id DESC', owner, start, end).map(entryRow);
  }
  private selected(owner: string, filter: LedgerFilter, map = this.budgetMap(owner)): LedgerEntry[] {
    const budget = filter.budgetId ? map.get(filter.budgetId) ?? missing() : undefined;
    if (filter.shopId) this.owned('ledger_shops', owner, filter.shopId);
    return this.entriesBetween(owner, filter.startDate, filter.endDate).filter(entry => {
      if (filter.type !== 'all' && entry.type !== filter.type) return false;
      if (filter.currency && entry.currency !== filter.currency) return false;
      if (filter.scope === 'personal' && entry.shopId || filter.scope === 'shop' && entry.shopId !== filter.shopId) return false;
      if (filter.category && entry.category !== filter.category || filter.tag && !entry.tags.includes(filter.tag)) return false;
      if (filter.search && !`${entry.note} ${entry.category} ${entry.tags.join(' ')}`.toLocaleLowerCase().includes(filter.search.toLocaleLowerCase())) return false;
      return !budget || this.matches(entry, budget, map);
    });
  }
  list(owner: string, filter: LedgerFilter): LedgerPage<LedgerEntry> {
    const map = this.budgetMap(owner), entries = this.selected(owner, filter, map); const start = (filter.page - 1) * filter.limit;
    return { items: entries.slice(start, start + filter.limit).map(entry=>this.decorate(entry,map)), total: entries.length, page: filter.page, limit: filter.limit, hasMore: start + filter.limit < entries.length };
  }
  summary(owner: string, filter: LedgerFilter): LedgerSummary {
    return summarizeLedgerEntries(this.selected(owner, filter), filter.startDate, filter.endDate);
  }
  accounts(owner: string): LedgerAccount[] {
    return this.rows(`SELECT a.*, COALESCE(SUM(CASE WHEN t.type='income' THEN COALESCE(t.base_amount_minor,t.amount_minor) ELSE -COALESCE(t.base_amount_minor,t.amount_minor) END),0) AS movement
      FROM ledger_accounts a LEFT JOIN ledger_transactions t ON t.account_id=a.id AND t.owner_id=a.owner_id WHERE a.owner_id=? GROUP BY a.id`, owner)
      .map(row => ({ ...stamp(row), name: String(row.name), currency: 'CNY', openingBalanceMinor: Number(row.opening_balance_minor), balanceMinor: Number(row.opening_balance_minor) + Number(row.movement), archived: false }));
  }
  private defaultAccount(owner: string): string {
    const old = this.db.queryOne<{ id: string }>('SELECT id FROM ledger_accounts WHERE owner_id=? AND name=?', owner, '日常账户');
    if (old) return old.id;
    const id = `acc_${randomUUID()}`; const now = new Date(this.now()).toISOString();
    this.db.execute('INSERT INTO ledger_accounts(id,owner_id,name,created_at,updated_at) VALUES (?,?,?,?,?)', id, owner, '日常账户', now, now);
    return id;
  }
  getEntry(owner: string, id: string): LedgerEntry { return this.decorate(entryRow(this.owned('ledger_transactions', owner, id)), this.budgetMap(owner)); }
  private checkEntry(owner: string, input: LedgerEntryInput, previousShopId?: string | null): void {
    const valid: readonly string[] = input.shopId ? input.type === 'income' ? SHOP_INCOME_CATEGORIES : SHOP_EXPENSE_CATEGORIES : input.type === 'income' ? LEDGER_INCOME_CATEGORIES : LEDGER_EXPENSE_CATEGORIES;
    if (!valid.includes(input.category)) invalid('类别与当前收支类型、个人/店铺范围不一致');
    if (input.shopId) { const shop = this.owned('ledger_shops', owner, input.shopId); if (shop.archived && input.shopId !== previousShopId) invalid('店铺已归档，不能新增流水'); }
    if (input.accountId) this.owned('ledger_accounts', owner, input.accountId);
    const map = this.budgetMap(owner);
    const candidate: LedgerEntry = { ...input, id: '', ownerUserId: owner, version: 1, createdAt: '', updatedAt: '', accountId: input.accountId ?? '', occurredOn: ledgerDay(input.occurredAt), baseAmountMinor: ledgerConvertToCny(input.amountMinor,input.currency,input.exchangeRate) ?? invalid('无法计算原币折算金额'), budgetIds: [], state: 'active', refundOfId: null, transferId: null };
    if (input.type === 'income' && input.manualBudgetIds.length) invalid('收入不占用支出预算');
    for (const id of input.manualBudgetIds) {
      const budget = map.get(id) ?? missing();
      if (budget.rule !== 'manual') invalid('自动预算无需手动绑定');
      if (!this.matches(candidate, budget, map)) invalid(`流水不在「${budget.name}」的日期、范围或上级规则内`);
    }
  }
  createEntry(owner: string, raw: unknown): LedgerEntry {
    const input = parse(ledgerEntryInputSchema, raw);
    return this.db.withTransaction(() => {
      this.checkEntry(owner, input); const id = `txn_${randomUUID()}`; const now = new Date(this.now()).toISOString();
      const accountId = input.accountId ?? this.defaultAccount(owner); const occurredAt = new Date(input.occurredAt).toISOString();
      const base = ledgerConvertToCny(input.amountMinor,input.currency,input.exchangeRate) ?? invalid('无法计算原币折算金额');
      this.db.execute(`INSERT INTO ledger_transactions(id,owner_id,account_id,type,amount_minor,currency,exchange_rate,base_amount_minor,occurred_at,occurred_on,category,note,tags,shop_id,manual_budget_ids,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, id, owner, accountId, input.type, input.amountMinor, input.currency, input.exchangeRate, base, occurredAt, ledgerDay(occurredAt), input.category, input.note, JSON.stringify(input.tags), input.shopId, JSON.stringify(input.manualBudgetIds), now, now);
      return this.getEntry(owner, id);
    });
  }
  updateEntry(owner: string, id: string, raw: unknown): LedgerEntry {
    const { expectedVersion, ...input } = parse(ledgerEntryUpdateSchema, raw);
    return this.db.withTransaction(() => {
      const old = this.owned('ledger_transactions', owner, id); this.version(old, expectedVersion);
      if (old.currency !== 'CNY' && (raw === null || typeof raw !== 'object' || !Object.hasOwn(raw,'currency'))) invalid('修改外币记录必须明确保留或更正原币币种及汇率');
      this.checkEntry(owner, input, old.shop_id ? String(old.shop_id) : null);
      const occurredAt = new Date(input.occurredAt).toISOString();
      const base = ledgerConvertToCny(input.amountMinor,input.currency,input.exchangeRate) ?? invalid('无法计算原币折算金额');
      this.db.execute(`UPDATE ledger_transactions SET account_id=?,type=?,amount_minor=?,currency=?,exchange_rate=?,base_amount_minor=?,occurred_at=?,occurred_on=?,category=?,note=?,tags=?,shop_id=?,manual_budget_ids=?,version=version+1,updated_at=? WHERE id=? AND owner_id=?`,
        input.accountId ?? String(old.account_id), input.type, input.amountMinor, input.currency, input.exchangeRate, base, occurredAt, ledgerDay(occurredAt), input.category, input.note, JSON.stringify(input.tags), input.shopId, JSON.stringify(input.manualBudgetIds), new Date(this.now()).toISOString(), id, owner);
      return this.getEntry(owner, id);
    });
  }
  deleteEntry(owner: string, id: string, version: number) {
    return this.db.withTransaction(() => { const row = this.owned('ledger_transactions', owner, id); this.version(row, version); this.db.execute('DELETE FROM ledger_transactions WHERE id=? AND owner_id=?', id, owner); return { id, deleted: true, version: version + 1 }; });
  }
  /** Internal compensation snapshots never come from client supplied rows. */
  deletionSnapshot(owner:string,kind:'transactions'|'budgets'|'shops',id:string){
    const table=({transactions:'ledger_transactions',budgets:'ledger_budgets',shops:'ledger_shops'} as const)[kind];
    const row=this.owned(table,owner,id);
    const linked=kind==='budgets'?this.rows('SELECT * FROM ledger_transactions WHERE owner_id=?',owner).filter(entry=>json<string[]>(entry.manual_budget_ids).includes(id)):[];
    return {row,linked};
  }
  restoreDeletion(owner:string,kind:'transactions'|'budgets'|'shops',deletedVersion:number,snapshot:ReturnType<LedgerService['deletionSnapshot']>){
    return this.db.withTransaction(()=>{
      const {row,linked}=snapshot,table={transactions:'ledger_transactions',budgets:'ledger_budgets',shops:'ledger_shops'}[kind],id=String(row.id);
      if(row.owner_id!==owner||Number(row.version)+1!==deletedVersion||this.db.queryOne(`SELECT id FROM ${table} WHERE id=?`,id))throw new ApiError('VERSION_CONFLICT',{message:'记录已经变化，不能恢复此删除'});
      if(kind==='transactions'){
        const entry=entryRow(row),input=Object.fromEntries(['accountId','type','amountMinor','currency','exchangeRate','occurredAt','category','note','tags','shopId','manualBudgetIds'].map(key=>[key,entry[key as keyof typeof entry]]));this.owned('ledger_accounts',owner,entry.accountId);this.checkEntry(owner,ledgerEntryInputSchema.parse(input),entry.shopId);
        for(const budgetId of entry.manualBudgetIds)this.owned('ledger_budgets',owner,budgetId);
      }else if(kind==='budgets'){
        const budget=budgetRow(row),input=Object.fromEntries(['name','amountMinor','startDate','endDate','rule','categories','tags','scope','shopId','parentId','note'].map(key=>[key,budget[key as keyof typeof budget]]));
        if(this.allBudgets(owner).length>=200)invalid('预算已达上限，请先清理');this.checkBudget(owner,ledgerBudgetInputSchema.parse(input),id);
        for(const entry of linked){const live=this.owned('ledger_transactions',owner,String(entry.id));this.version(live,Number(entry.version)+1);if(String(live.manual_budget_ids)!==JSON.stringify(json<string[]>(entry.manual_budget_ids).filter(value=>value!==id)))throw new ApiError('VERSION_CONFLICT',{message:'关联账目已经调整，不能恢复此预算'});}
      }
      // Table names are fixed above; column identifiers come only from the installed table schema.
      const columns=(this.db.getDb().prepare(`PRAGMA table_info(${table})`).all() as {name:string}[]).map(column=>column.name);
      const restored={...row,version:deletedVersion+1,updated_at:new Date(this.now()).toISOString()};
      this.db.execute(`INSERT INTO ${table} (${columns.join(',')}) VALUES (${columns.map(()=>'?').join(',')})`,...columns.map(column=>restored[column as keyof typeof restored] as SQLInputValue));
      for(const entry of linked)this.db.execute('UPDATE ledger_transactions SET manual_budget_ids=?,version=version+1,updated_at=? WHERE id=? AND owner_id=? AND version=?',entry.manual_budget_ids!,new Date(this.now()).toISOString(),entry.id!,owner,Number(entry.version)+1);
      if(kind==='transactions')return this.getEntry(owner,id);
      if(kind==='budgets')return this.budgets(owner).find(value=>value.id===id)??missing();
      return this.shops(owner,'2000-01-01','2100-12-31').find(value=>value.id===id)??missing();
    });
  }
  budgets(owner: string): LedgerBudget[] {
    const map = this.budgetMap(owner); const values = [...map.values()];
    const first = values[0];
    if (!first) return [];
    const entries = this.entriesBetween(owner, values.reduce((date,b) => b.startDate < date ? b.startDate : date, first.startDate), values.reduce((date,b) => b.endDate > date ? b.endDate : date, first.endDate));
    const today = ledgerDay(new Date(this.now()).toISOString());
    return values.map(budget => {
      const matched = entries.filter(entry => this.matches(entry, budget, map)); const spentMinor = matched.reduce((sum,e) => sum + e.baseAmountMinor, 0);
      const usedPercent = Math.round(spentMinor / budget.amountMinor * 1000) / 10;
      const status = spentMinor > budget.amountMinor ? 'exceeded' : today < budget.startDate ? 'not_started' : today > budget.endDate ? 'ended' : usedPercent >= 80 ? 'warning' : 'healthy';
      return { ...budget, currency: 'CNY', spentMinor, remainingMinor: budget.amountMinor - spentMinor, usedPercent, entryCount: matched.length, status };
    });
  }
  private checkBudget(owner: string, input: LedgerBudgetInput, id?: string): void {
    if (input.shopId) this.owned('ledger_shops', owner, input.shopId);
    const budgets = this.allBudgets(owner);
    if (input.parentId && !budgets.some(b=>b.id===input.parentId)) missing();
    const problem = ledgerBudgetConstraint(input,budgets,id); if(problem) invalid(problem);
  }
  createBudget(owner: string, raw: unknown): LedgerBudget {
    const input = parse(ledgerBudgetInputSchema, raw);
    return this.db.withTransaction(() => {
      if (this.allBudgets(owner).length >= 200) invalid('预算最多 200 个，请先清理历史预算');
      this.checkBudget(owner, input); const id = `bud_${randomUUID()}`; const now = new Date(this.now()).toISOString();
      this.db.execute(`INSERT INTO ledger_budgets(id,owner_id,name,amount_minor,start_date,end_date,rule,categories,tags,scope,shop_id,parent_id,note,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        id, owner, input.name, input.amountMinor, input.startDate, input.endDate, input.rule, JSON.stringify(input.categories), JSON.stringify(input.tags), input.scope, input.shopId, input.parentId, input.note, now, now);
      return this.budgets(owner).find(b => b.id === id) ?? missing();
    });
  }
  updateBudget(owner: string, id: string, raw: unknown): LedgerBudget {
    const { expectedVersion, ...input } = parse(ledgerBudgetUpdateSchema, raw);
    return this.db.withTransaction(() => {
      const old = this.owned('ledger_budgets', owner, id); this.version(old, expectedVersion); this.checkBudget(owner, input, id);
      this.db.execute('UPDATE ledger_budgets SET name=?,amount_minor=?,start_date=?,end_date=?,rule=?,categories=?,tags=?,scope=?,shop_id=?,parent_id=?,note=?,version=version+1,updated_at=? WHERE id=? AND owner_id=?',
        input.name, input.amountMinor, input.startDate, input.endDate, input.rule, JSON.stringify(input.categories), JSON.stringify(input.tags), input.scope, input.shopId, input.parentId, input.note, new Date(this.now()).toISOString(), id, owner);
      return this.budgets(owner).find(b => b.id === id) ?? missing();
    });
  }
  deleteBudget(owner: string, id: string, version: number) {
    return this.db.withTransaction(() => {
      const row = this.owned('ledger_budgets', owner, id); this.version(row, version);
      if (this.allBudgets(owner).some(b => b.parentId === id)) invalid('请先删除或移出子预算');
      for (const entry of this.rows('SELECT * FROM ledger_transactions WHERE owner_id=?', owner).map(entryRow)) if (entry.manualBudgetIds.includes(id)) {
        this.db.execute('UPDATE ledger_transactions SET manual_budget_ids=?,version=version+1,updated_at=? WHERE id=? AND owner_id=?', JSON.stringify(entry.manualBudgetIds.filter(value => value !== id)), new Date(this.now()).toISOString(), entry.id, owner);
      }
      this.db.execute('DELETE FROM ledger_budgets WHERE id=? AND owner_id=?', id, owner); return { id, deleted: true, version: version + 1 };
    });
  }
  shops(owner: string, start: string, end: string): LedgerShop[] {
    return this.rows(`SELECT s.*, COALESCE(SUM(CASE WHEN t.type='income' THEN COALESCE(t.base_amount_minor,t.amount_minor) ELSE 0 END),0) AS income,
      COALESCE(SUM(CASE WHEN t.type='expense' THEN COALESCE(t.base_amount_minor,t.amount_minor) ELSE 0 END),0) AS expense, COUNT(t.id) AS count
      FROM ledger_shops s LEFT JOIN ledger_transactions t ON t.shop_id=s.id AND t.owner_id=s.owner_id AND t.occurred_on>=? AND t.occurred_on<=?
      WHERE s.owner_id=? GROUP BY s.id ORDER BY s.archived,s.created_at DESC`, start, end, owner)
      .map(row => ({ ...stamp(row), name: String(row.name), description: String(row.description), kind: row.kind as LedgerShopInput['kind'], color: row.color as LedgerShopInput['color'], archived: Boolean(row.archived),
        incomeMinor: Number(row.income), expenseMinor: Number(row.expense), profitMinor: Number(row.income) - Number(row.expense), entryCount: Number(row.count) }));
  }
  createShop(owner: string, raw: unknown): LedgerShop {
    const input = parse(ledgerShopInputSchema, raw);
    return this.db.withTransaction(() => {
      if (this.rows('SELECT id FROM ledger_shops WHERE owner_id=?', owner).length >= 100) invalid('店铺最多 100 个');
      const id = `shop_${randomUUID()}`; const now = new Date(this.now()).toISOString();
      this.db.execute('INSERT INTO ledger_shops(id,owner_id,name,description,kind,color,archived,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)', id, owner, input.name, input.description, input.kind, input.color, Number(input.archived), now, now);
      return this.shops(owner, '2000-01-01', '2100-12-31').find(shop => shop.id === id) ?? missing();
    });
  }
  updateShop(owner: string, id: string, raw: unknown): LedgerShop {
    const { expectedVersion, ...input } = parse(ledgerShopUpdateSchema, raw);
    return this.db.withTransaction(() => {
      const old = this.owned('ledger_shops', owner, id); this.version(old, expectedVersion);
      this.db.execute('UPDATE ledger_shops SET name=?,description=?,kind=?,color=?,archived=?,version=version+1,updated_at=? WHERE id=? AND owner_id=?', input.name, input.description, input.kind, input.color, Number(input.archived), new Date(this.now()).toISOString(), id, owner);
      return this.shops(owner, '2000-01-01', '2100-12-31').find(shop => shop.id === id) ?? missing();
    });
  }
  deleteShop(owner: string, id: string, version: number) {
    return this.db.withTransaction(() => {
      this.version(this.owned('ledger_shops', owner, id), version);
      if (this.db.queryOne('SELECT id FROM ledger_transactions WHERE owner_id=? AND shop_id=? LIMIT 1', owner, id) || this.db.queryOne('SELECT id FROM ledger_budgets WHERE owner_id=? AND shop_id=? LIMIT 1', owner, id)) invalid('店铺已有流水或预算，请归档以保留历史');
      this.db.execute('DELETE FROM ledger_shops WHERE id=? AND owner_id=?', id, owner); return { id, deleted: true, version: version + 1 };
    });
  }
  workspace(owner: string, filter: LedgerFilter) {
    const tags = new Set<string>();
    for (const row of this.rows('SELECT tags FROM ledger_transactions WHERE owner_id=?', owner)) for (const tag of json<string[]>(row.tags)) tags.add(tag);
    for (const budget of this.allBudgets(owner)) for (const tag of budget.tags) tags.add(tag);
    return { accounts: this.accounts(owner), budgets: this.budgets(owner), shops: this.shops(owner, filter.startDate, filter.endDate), tags: [...tags].sort((a,b) => a.localeCompare(b, 'zh-CN')) };
  }
}
