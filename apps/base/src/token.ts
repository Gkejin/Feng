import { randomBytes, timingSafeEqual } from 'node:crypto';

export function createToken(): string {
  return randomBytes(32).toString('hex');
}

/**
 * 令牌比较走常量时间：长度不同直接 false，长度相同再用 timingSafeEqual 比 Buffer，
 * 免得逐字节比到第一个不同的字节就返回，从耗时上漏出长度和前缀。
 */
export function tokensMatch(
  received: string | readonly string[] | undefined,
  expected: string,
): boolean {
  if (typeof received !== 'string') {
    return false;
  }
  const left = Buffer.from(received, 'utf8');
  const right = Buffer.from(expected, 'utf8');
  if (left.length !== right.length) {
    return false;
  }
  return timingSafeEqual(left, right);
}
