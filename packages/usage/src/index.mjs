/** 用量口径共用的纯函数：本地日键与金额文案，后端日志和前端卡片不再各写一套。 */
const CURRENCY_SYMBOL = {
  CNY: '¥',
  USD: '$',
  EUR: '€',
  GBP: '£',
};

export function localDayKey(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}

export function formatUsageCost(cost, currency = '') {
  if (!Number.isFinite(cost) || cost < 0) return '';
  const amount = cost.toFixed(2);
  const symbol = CURRENCY_SYMBOL[currency.toUpperCase()] ?? '';
  if (symbol !== '') return '花费 ' + symbol + amount;
  if (currency === '') return '花费 ' + amount + '（没报币种）';
  return '花费 ' + amount + ' ' + currency;
}
