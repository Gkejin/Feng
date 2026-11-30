import { describe, expect, it } from 'vitest';
import { semanticNote } from './KnowledgeAsk';

describe('问答里那句「这次按意思找用没用上」', () => {
  it('没接、算好了、正在算、出错各说一句人话', () => {
    expect(semanticNote(null)).toContain('只按字面找');
    expect(semanticNote({ state: 'off' })).toContain('模型服务');
    expect(semanticNote({ state: 'ready', total: 120 })).toContain('120 段');
    expect(semanticNote({ state: 'indexing', done: 30, total: 120 })).toContain('30/120');
    expect(semanticNote({ state: 'failed', reason: '密钥不对' })).toContain('密钥不对');
  });
});
