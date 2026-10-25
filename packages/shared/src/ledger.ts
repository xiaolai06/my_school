import { z } from 'zod';
import { LEDGER_CURRENCY_CODES, ledgerConvertToCny, ledgerCurrencyInfo, ledgerRateScaled, type LedgerCurrency } from './ledger-currency.js';

export const LEDGER_EXPENSE_CATEGORIES = ['餐饮', '购物', '交通', '学习', '住房', '娱乐', '医疗', '人情', '其他支出'] as const;
export const LEDGER_INCOME_CATEGORIES = ['生活费', '工资兼职', '奖学金', '红包', '其他收入'] as const;
export const SHOP_EXPENSE_CATEGORIES = ['进货采购', '材料包装', '物流运输', '租金水电', '推广服务', '其他经营支出'] as const;
export const SHOP_INCOME_CATEGORIES = ['商品销售', '服务收入', '其他经营收入'] as const;
export const LEDGER_TIMEZONE = 'Asia/Shanghai';
export const MAX_LEDGER_AMOUNT = 100_000_000; // 分：单笔最高 100 万元

export function isLedgerDate(value: string): boolean {
  const time = Date.parse(`${value}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && value >= '2000-01-01' && value <= '2100-12-31' && Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}
export const ledgerDateSchema = z.string().refine(value => {
  try { return isLedgerDate(value); } catch { return false; }
}, '请选择有效日期（2000—2100 年）');
export const ledgerIdSchema = z.string().min(1).max(96).regex(/^[A-Za-z0-9._:-]+$/);
const amount = z.number().int('金额必须使用整数分').positive('金额必须大于零').max(MAX_LEDGER_AMOUNT, '金额不能超过 100 万元');
const tags = z.array(z.string().trim().min(1).max(20)).max(10).transform(values => [...new Set(values)]);
const categories = [...LEDGER_EXPENSE_CATEGORIES, ...LEDGER_INCOME_CATEGORIES, ...SHOP_EXPENSE_CATEGORIES, ...SHOP_INCOME_CATEGORIES] as const;
const entryBase = z.object({
  type: z.enum(['income', 'expense']), amountMinor: amount, currency: z.enum(LEDGER_CURRENCY_CODES).default('CNY'),
  exchangeRate: z.string().trim().max(12).refine(value => ledgerRateScaled(value) !== null, '汇率须大于零，最多六位小数').nullable().default(null),
  accountId: ledgerIdSchema.optional(),
  occurredAt: z.string().datetime({ offset: true }).refine(value => {
    try { return isLedgerDate(ledgerDay(value)); } catch { return false; }
  }, '发生时间超出支持范围'),
  category: z.enum(categories), note: z.string().trim().max(300).default(''), tags: tags.default([]),
  shopId: ledgerIdSchema.nullable().default(null), manualBudgetIds: z.array(ledgerIdSchema).max(20).transform(values => [...new Set(values)]).default([]),
}).strict();
const checkEntryCurrency = (value: z.infer<typeof entryBase>, ctx: z.RefinementCtx): void => {
  const base = ledgerConvertToCny(value.amountMinor, value.currency, value.exchangeRate);
  if (base === null) ctx.addIssue({ code: 'custom', path: ['exchangeRate'], message: value.currency === 'CNY' ? '人民币汇率只能为 1' : '请填写 1 单位原币折合人民币的实际汇率' });
  else if (base <= 0 || base > MAX_LEDGER_AMOUNT) ctx.addIssue({ code: 'custom', path: ['amountMinor'], message: '折算人民币须至少 0.01 元且不超过 100 万元' });
};
export const ledgerEntryInputSchema = entryBase.superRefine(checkEntryCurrency);
export const ledgerEntryUpdateSchema = entryBase.extend({ expectedVersion: z.number().int().positive() }).superRefine(checkEntryCurrency);
export type LedgerEntryInput = z.infer<typeof ledgerEntryInputSchema>;
export interface LedgerEntity { id: string; ownerUserId: string; version: number; createdAt: string; updatedAt: string }
export interface LedgerEntry extends LedgerEntity, LedgerEntryInput { accountId: string; occurredOn: string; baseAmountMinor: number; budgetIds: string[]; state: 'active'; refundOfId: null; transferId: null }
export interface LedgerAccount extends LedgerEntity { name: string; currency: 'CNY'; openingBalanceMinor: number; balanceMinor: number; archived: boolean }

const budgetBase = z.object({
  name: z.string().trim().min(1, '请输入预算名称').max(40), amountMinor: amount,
  startDate: ledgerDateSchema, endDate: ledgerDateSchema,
  rule: z.enum(['all', 'category', 'tag', 'manual']),
  categories: z.array(z.enum(categories)).max(20).transform(values => [...new Set(values)]).default([]), tags: tags.default([]),
  scope: z.enum(['personal', 'all', 'shop']).default('personal'), shopId: ledgerIdSchema.nullable().default(null),
  parentId: ledgerIdSchema.nullable().default(null), note: z.string().trim().max(300).default(''),
}).strict();
const checkBudget = (value: z.infer<typeof budgetBase>, ctx: z.RefinementCtx): void => {
  if (value.endDate < value.startDate || Date.parse(value.endDate) - Date.parse(value.startDate) > 365 * 86_400_000) ctx.addIssue({ code: 'custom', path: ['endDate'], message: '结束日期须不早于开始日期，期间最多 366 天' });
  if (value.rule === 'category' && !value.categories.length) ctx.addIssue({ code: 'custom', path: ['categories'], message: '至少选择一个类别' });
  if (value.rule === 'tag' && !value.tags.length) ctx.addIssue({ code: 'custom', path: ['tags'], message: '至少选择一个标签' });
  if ((value.scope === 'shop') !== (value.shopId !== null)) ctx.addIssue({ code: 'custom', path: ['shopId'], message: '店铺范围必须指定店铺，其他范围不能指定店铺' });
  if (value.rule !== 'category' && value.categories.length || value.rule !== 'tag' && value.tags.length) ctx.addIssue({ code: 'custom', message: '匹配条件与预算规则不一致' });
};
export const ledgerBudgetInputSchema = budgetBase.superRefine(checkBudget);
export const ledgerBudgetUpdateSchema = budgetBase.extend({ expectedVersion: z.number().int().positive() }).superRefine(checkBudget);
export type LedgerBudgetInput = z.infer<typeof ledgerBudgetInputSchema>;
export interface LedgerBudget extends LedgerEntity, LedgerBudgetInput {
  currency: 'CNY'; spentMinor: number; remainingMinor: number; usedPercent: number; entryCount: number;
  status: 'not_started' | 'healthy' | 'warning' | 'exceeded' | 'ended';
}
export const ledgerShopInputSchema = z.object({
  name: z.string().trim().min(1, '请输入店铺名称').max(40), description: z.string().trim().max(300).default(''),
  kind: z.enum(['goods', 'service', 'mixed']).default('goods'), color: z.enum(['blue', 'green', 'orange', 'purple']).default('blue'),
  archived: z.boolean().default(false),
}).strict();
export const ledgerShopUpdateSchema = ledgerShopInputSchema.extend({ expectedVersion: z.number().int().positive() });
export type LedgerShopInput = z.infer<typeof ledgerShopInputSchema>;
export interface LedgerShop extends LedgerEntity, LedgerShopInput { incomeMinor: number; expenseMinor: number; profitMinor: number; entryCount: number }
export const ledgerFilterSchema = z.object({
  startDate: ledgerDateSchema, endDate: ledgerDateSchema, type: z.enum(['all', 'income', 'expense']).default('all'),
  scope: z.enum(['all', 'personal', 'shop']).default('all'), shopId: ledgerIdSchema.optional(),
  category: z.enum(categories).optional(), tag: z.string().trim().min(1).max(20).optional(), currency: z.enum(LEDGER_CURRENCY_CODES).optional(),
  search: z.string().trim().max(100).default(''), page: z.coerce.number().int().min(1).max(100000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25), budgetId: ledgerIdSchema.optional(),
}).strict().superRefine((value, ctx) => {
  if (value.startDate > value.endDate || Date.parse(value.endDate) - Date.parse(value.startDate) > 365 * 86_400_000) ctx.addIssue({ code: 'custom', path: ['endDate'], message: '查询期间须为 1—366 天' });
  if (value.scope === 'shop' && !value.shopId || value.scope !== 'shop' && value.shopId) ctx.addIssue({ code: 'custom', path: ['shopId'], message: '请选择正确的店铺范围' });
});
export type LedgerFilter = z.infer<typeof ledgerFilterSchema>;
export interface LedgerPage<T> { items: T[]; total: number; page: number; limit: number; hasMore: boolean }
export interface LedgerSummary {
  startDate: string; endDate: string; timezone: typeof LEDGER_TIMEZONE; currency: 'CNY'; refundMinor: 0; incomeMinor: number; expenseMinor: number; netMinor: number; count: number;
  daily: Array<{ date: string; incomeMinor: number; expenseMinor: number }>;
  categories: Array<{ category: string; type: 'income' | 'expense'; amountMinor: number; count: number }>;
  tags: Array<{ tag: string; expenseMinor: number; count: number }>;
}
export interface LedgerWorkspace { accounts: LedgerAccount[]; budgets: LedgerBudget[]; shops: LedgerShop[]; tags: string[] }

/** 严格十进制字符串解析，不使用浮点金额乘 100。 */
export function parseLedgerMoney(value: string, currency: LedgerCurrency = 'CNY'): number | null {
  const digits = ledgerCurrencyInfo(currency).digits;
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(value.trim())) return null;
  const [whole = '', fraction = ''] = value.trim().split('.');
  if (fraction.length > digits) return null;
  const minor = Number(whole) * 10 ** digits + Number(fraction.padEnd(digits, '0'));
  return minor > 0 && minor <= MAX_LEDGER_AMOUNT ? minor : null;
}
export function ledgerDay(occurredAt: string): string { return new Date(Date.parse(occurredAt) + 8 * 3_600_000).toISOString().slice(0, 10); }

/** 服务端与隔离示例预览共用相同整数分统计口径。 */
export function summarizeLedgerEntries(entries: readonly LedgerEntry[], startDate: string, endDate: string): LedgerSummary {
  const daily = new Map<string, LedgerSummary['daily'][number]>();
  for (let time = Date.parse(startDate); time <= Date.parse(endDate); time += 86_400_000) {
    const date = new Date(time).toISOString().slice(0, 10); daily.set(date, { date, incomeMinor: 0, expenseMinor: 0 });
  }
  const categories = new Map<string, LedgerSummary['categories'][number]>(); const tags = new Map<string, LedgerSummary['tags'][number]>();
  let incomeMinor = 0; let expenseMinor = 0; let count = 0;
  for (const entry of entries) {
    if (entry.occurredOn < startDate || entry.occurredOn > endDate) continue;
    count++; const value = entry.baseAmountMinor;
    if (entry.type === 'income') incomeMinor += value; else expenseMinor += value;
    const day = daily.get(entry.occurredOn); if (day) day[entry.type === 'income' ? 'incomeMinor' : 'expenseMinor'] += value;
    const key = `${entry.type}:${entry.category}`;
    const group = categories.get(key) ?? { category: entry.category, type: entry.type, amountMinor: 0, count: 0 };
    group.amountMinor += value; group.count++; categories.set(key, group);
    if (entry.type === 'expense') for (const tag of entry.tags) {
      const group = tags.get(tag) ?? { tag, expenseMinor: 0, count: 0 }; group.expenseMinor += value; group.count++; tags.set(tag, group);
    }
  }
  return { startDate, endDate, timezone: LEDGER_TIMEZONE, currency: 'CNY', refundMinor: 0, incomeMinor, expenseMinor, netMinor: incomeMinor - expenseMinor, count,
    daily: [...daily.values()], categories: [...categories.values()].sort((a,b) => b.amountMinor - a.amountMinor), tags: [...tags.values()].sort((a,b) => b.expenseMinor - a.expenseMinor) };
}

/** 真实业务与隔离示例共用层级规则；调用者仍需验证本人店铺/父预算权限。 */
export function ledgerBudgetConstraint(input: LedgerBudgetInput, budgets: readonly (LedgerEntity & LedgerBudgetInput)[], id?: string): string | null {
  const categories: readonly string[] = input.scope === 'personal' ? LEDGER_EXPENSE_CATEGORIES : input.scope === 'shop' ? SHOP_EXPENSE_CATEGORIES : [...LEDGER_EXPENSE_CATEGORIES,...SHOP_EXPENSE_CATEGORIES];
  if (input.categories.some(category=>!categories.includes(category))) return '预算类别必须是当前范围内的支出类别';
  const map=new Map(budgets.map(b=>[b.id,b]));let parent=input.parentId?map.get(input.parentId):undefined;let depth=0;
  if(input.parentId&&!parent)return '上级预算不存在';
  while(parent){
    if(parent.id===id)return '预算不能形成循环';
    if(++depth>=8)return '预算层级最多 8 层';
    if(input.startDate<parent.startDate||input.endDate>parent.endDate)return '子预算期间必须在上级预算期间内';
    if(parent.scope==='personal'&&input.scope!=='personal'||parent.scope==='shop'&&(input.scope!=='shop'||input.shopId!==parent.shopId))return '子预算范围必须包含于上级预算范围';
    parent=parent.parentId?map.get(parent.parentId):undefined;
  }
  if(id){
    const checkChildren=(parentId:string,level:number):string|null=>{
      for(const child of budgets)if(child.parentId===parentId){
        if(level+1>8)return '移动后预算层级超过 8 层';
        if(parentId===id&&(child.startDate<input.startDate||child.endDate>input.endDate||input.scope==='personal'&&child.scope!=='personal'||input.scope==='shop'&&(child.scope!=='shop'||child.shopId!==input.shopId)))return '新规则与现有子预算冲突，请先调整子预算';
        const problem=checkChildren(child.id,level+1);if(problem)return problem;
      }
      return null;
    };
    return checkChildren(id,depth+1);
  }
  return null;
}

/** 规则预览与服务端统计共用；前端预览不替代后端权限校验。 */
export function ledgerBudgetMatches(entry: Pick<LedgerEntry, 'type' | 'occurredOn' | 'shopId' | 'category' | 'tags' | 'manualBudgetIds'>, budget: LedgerEntity & LedgerBudgetInput, map: ReadonlyMap<string, LedgerEntity & LedgerBudgetInput>, depth = 0): boolean {
  if (depth > 8 || entry.type !== 'expense' || entry.occurredOn < budget.startDate || entry.occurredOn > budget.endDate) return false;
  if (budget.scope === 'personal' && entry.shopId || budget.scope === 'shop' && entry.shopId !== budget.shopId) return false;
  if (budget.parentId) {
    const parent = map.get(budget.parentId); if (!parent || !ledgerBudgetMatches(entry, parent, map, depth + 1)) return false;
  }
  if (budget.rule === 'all') return true;
  if (budget.rule === 'category') return budget.categories.includes(entry.category);
  if (budget.rule === 'tag') return budget.tags.some(tag => entry.tags.includes(tag));
  return entry.manualBudgetIds.some(id => {
    let current = map.get(id);
    for (let level = 0; current && level <= 8; level++) {
      if (current.id === budget.id) return true;
      current = current.parentId ? map.get(current.parentId) : undefined;
    }
    return false;
  });
}
