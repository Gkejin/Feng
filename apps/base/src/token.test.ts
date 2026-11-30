import { describe, expect, it } from 'vitest';
import { createToken } from './token';

describe('createToken', () => {
  it('返回 64 位十六进制串', () => {
    expect(createToken()).toMatch(/^[0-9a-f]{64}$/);
  });

  it('两次调用得到不同的口令', () => {
    expect(createToken()).not.toBe(createToken());
  });
});
