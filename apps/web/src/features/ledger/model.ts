import { ledgerDay, formatLedgerAmount, ledgerCurrencyInfo, type LedgerCurrency, type LedgerBudget, type LedgerEntry, type LedgerShop } from '@orulink/shared';
export const money = formatLedgerAmount;
export const today = () => ledgerDay(new Date().toISOString());
export const monthRange = (offset = 0): [string, string] => {
  const date = new Date(`${today()}T00:00:00Z`);
  return [new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + offset, 1)).toISOString().slice(0,10), new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + offset + 1, 0)).toISOString().slice(0,10)];
};
export const dateLabel = (value: string) => value.replaceAll('-', '.');
export const plainTag = (value:string) => value.replace(/^#+\s*/,'');
export const ruleLabel = (budget: LedgerBudget) => ({ all: '全部支出', category: budget.categories.join(' / '), tag: budget.tags.map(plainTag).join(' / '), manual: '指定支出' })[budget.rule];
export const statusLabel: Record<LedgerBudget['status'], string> = { healthy: '预算充足', warning: '接近上限', exceeded: '已超预算', ended: '期间结束', not_started: '尚未开始' };
export const kindLabel: Record<LedgerShop['kind'], string> = { goods: '商品经营', service: '服务经营', mixed: '综合经营' };
export const inputMoney = (minor: number, currency: LedgerCurrency = 'CNY') => { const digits=ledgerCurrencyInfo(currency).digits; const scale=10**digits; return digits ? `${Math.floor(minor/scale)}.${String(minor%scale).padStart(digits,'0')}` : String(minor); };
export const entryInput = (entry: LedgerEntry) => ({ type: entry.type, amountMinor: entry.amountMinor, currency: entry.currency, exchangeRate: entry.exchangeRate, accountId: entry.accountId, occurredAt: entry.occurredAt, category: entry.category, note: entry.note, tags: entry.tags, shopId: entry.shopId, manualBudgetIds: entry.manualBudgetIds });
export const budgetInput = (budget: LedgerBudget) => ({ name: budget.name, amountMinor: budget.amountMinor, startDate: budget.startDate, endDate: budget.endDate, rule: budget.rule, categories: budget.categories, tags: budget.tags, scope: budget.scope, shopId: budget.shopId, parentId: budget.parentId, note: budget.note });
export const shopInput = (shop: LedgerShop) => ({ name: shop.name, description: shop.description, kind: shop.kind, color: shop.color, archived: shop.archived });
