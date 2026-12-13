import { describe, expect, it } from 'vitest';
import { findSecrets, redact } from '../../packages/redact/index.mjs';

// AIza 加 35 位字母数字，共 39 字符；Sy 之后还有 33 位。
const GOOGLE_KEY = `AIzaSy${'abcdefghijklmnopqrstuvwxyz0123456'}`;

describe('google-api-key 规则', () => {
  it('单独出现的谷歌密钥由本条规则认出并整段打码', () => {
    expect(findSecrets(GOOGLE_KEY).map((item) => item.rule)).toEqual(['google-api-key']);
    expect(redact(GOOGLE_KEY)).toBe(`«redacted ${GOOGLE_KEY.length} chars»`);
  });

  it('key= 后面的谷歌密钥被认出，键名保留、密钥不残留', () => {
    const text = `key=${GOOGLE_KEY}`;
    const hits = findSecrets(text);
    expect(hits).toHaveLength(1);
    expect(hits.map((item) => item.rule)).toEqual(['google-api-key']);
    const masked = redact(text);
    expect(masked.startsWith('key=')).toBe(true);
    expect(masked).toContain('«redacted');
    expect(masked).not.toContain(GOOGLE_KEY);
  });

  it('普通英文里的 AIzaX 短串不打码', () => {
    const text = '这是一段 AIzaX 短串，不是密钥';
    expect(findSecrets(text)).toEqual([]);
    expect(redact(text)).toBe(text);
  });
});
