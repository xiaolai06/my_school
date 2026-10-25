export const LEDGER_CURRENCY_CODES = ['CNY', 'USD', 'EUR', 'GBP', 'JPY', 'HKD', 'TWD', 'SGD', 'AUD'] as const;
export type LedgerCurrency = typeof LEDGER_CURRENCY_CODES[number];
export const LEDGER_CURRENCIES: ReadonlyArray<{ code: LedgerCurrency; name: string; symbol: string; digits: number }> = [
  { code: 'CNY', name: '人民币', symbol: '¥', digits: 2 }, { code: 'USD', name: '美元', symbol: '$', digits: 2 },
  { code: 'EUR', name: '欧元', symbol: '€', digits: 2 }, { code: 'GBP', name: '英镑', symbol: '£', digits: 2 },
  { code: 'JPY', name: '日元', symbol: '¥', digits: 0 }, { code: 'HKD', name: '港币', symbol: 'HK$', digits: 2 },
  { code: 'TWD', name: '新台币', symbol: 'NT$', digits: 2 }, { code: 'SGD', name: '新加坡元', symbol: 'S$', digits: 2 },
  { code: 'AUD', name: '澳元', symbol: 'A$', digits: 2 },
];
export const ledgerCurrencyInfo = (code: LedgerCurrency) => LEDGER_CURRENCIES.find(item => item.code === code) ?? LEDGER_CURRENCIES[0]!;
const RATE_SCALE = 1_000_000n;
export function ledgerRateScaled(value: string | null): bigint | null {
  if (value === null || !/^\d{1,5}(\.\d{1,6})?$/.test(value.trim())) return null;
  const [whole = '0', fraction = ''] = value.trim().split('.');
  const scaled = BigInt(whole) * RATE_SCALE + BigInt(fraction.padEnd(6, '0'));
  return scaled > 0n ? scaled : null;
}
const roundedRatio = (numerator: bigint, denominator: bigint): number | null => {
  const sign = numerator < 0n ? -1n : 1n;
  const rounded = sign * ((numerator * sign + denominator / 2n) / denominator);
  const value = Number(rounded);
  return Number.isSafeInteger(value) ? value : null;
};
/** 1 原币主要单位 = exchangeRate 人民币元；整数/BigInt 四舍五入，历史汇率不随显示币种重算。 */
export function ledgerConvertToCny(amountMinor: number, currency: LedgerCurrency, exchangeRate: string | null): number | null {
  if (!Number.isSafeInteger(amountMinor)) return null;
  if (currency === 'CNY') return exchangeRate === null || ledgerRateScaled(exchangeRate) === RATE_SCALE ? amountMinor : null;
  const rate = ledgerRateScaled(exchangeRate); if (rate === null) return null;
  return roundedRatio(BigInt(amountMinor) * rate * 100n, BigInt(10 ** ledgerCurrencyInfo(currency).digits) * RATE_SCALE);
}
/** 仅用于参考显示：将人民币统计值按用户指定汇率折算为另一币种，绝不改变原记录。 */
export function ledgerConvertFromCny(baseMinor: number, currency: LedgerCurrency, exchangeRate: string | null): number | null {
  if (!Number.isSafeInteger(baseMinor)) return null;
  if (currency === 'CNY') return baseMinor;
  const rate = ledgerRateScaled(exchangeRate); if (rate === null) return null;
  return roundedRatio(BigInt(baseMinor) * BigInt(10 ** ledgerCurrencyInfo(currency).digits) * RATE_SCALE, rate * 100n);
}
export function formatLedgerAmount(minor: number, currency: LedgerCurrency = 'CNY'): string {
  const digits = ledgerCurrencyInfo(currency).digits;
  return new Intl.NumberFormat('zh-CN', { style: 'currency', currency, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(minor / 10 ** digits);
}
