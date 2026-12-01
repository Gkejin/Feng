import { describe, expect, it } from 'vitest';
import { explainError } from '@feng/contracts';
import { butlerSummary } from './CommandFailureBanner';

describe('报错交给管家的摘要', () => {
  it('写清哪个插件、做什么没成、分到哪一类，带打过码的原始信息', () => {
    const text = butlerSummary(
      {
        code: 'COMMAND_FAILED',
        message: '«redacted 12 chars» 连不上',
        cause: undefined,
        action: 'plugin:load',
        pluginId: 'sample-panel',
      },
      '网络连接不上',
    );
    expect(text).toContain('插件「sample-panel」加载没成');
    expect(text).toContain('网络连接不上');
    expect(text).toContain('已打码');
  });

  it('分不出类的错误给「问风怎么处理」，额度用完给「换个模型」，不出查文档', () => {
    expect(explainError('something odd').actions.map((item) => item.kind)).toEqual([
      'retry',
      'butler',
      'dismiss',
    ]);
    expect(explainError('quota exhausted').actions.map((item) => item.kind)).toContain(
      'switchModel',
    );
  });
});
