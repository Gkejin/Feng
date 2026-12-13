import { describe, expect, it } from 'vitest';
import { keyStateText, listViewFrom } from './ModelServices';

describe('模型服务一节读壳回来的清单', () => {
  it('服务按契约过一遍，坏条目说明原因；密钥状态只认三种', () => {
    const view = listViewFrom({
      services: [
        {
          id: 'anthropic',
          name: 'Anthropic',
          type: 'anthropic',
          baseUrl: 'https://api.anthropic.com/v1',
          models: ['claude-sonnet-5-5'],
          secretRef: 1,
          enabled: true,
        },
        { id: 'BAD', type: 'anthropic', baseUrl: 'https://x', secretRef: 2 },
      ],
      keys: { anthropic: { state: 'available', maskedTail: 'abcd' }, other: { state: '乱写' } },
      butlerModel: 'anthropic/claude-sonnet-5-5',
      fengModel: '',
      knowledgeModel: 'siliconflow/BAAI/bge-m3',
      problems: ['壳那边的一条提示'],
    });
    expect(view.services.map((item) => item.baseUrl)).toEqual(['https://api.anthropic.com']);
    expect(view.problems).toHaveLength(2);
    expect(view.knowledgeModel).toBe('siliconflow/BAAI/bge-m3');
    expect(view.keys['other']?.state).toBe('unconfigured');
    expect(view.butlerModel).toBe('anthropic/claude-sonnet-5-5');
  });

  it('不是对象时给空清单', () => {
    expect(listViewFrom(null).services).toEqual([]);
  });

  it('密钥状态说成人话，只露末尾几位', () => {
    expect(keyStateText(undefined)).toBe('还没保存密钥');
    expect(keyStateText({ state: 'undecryptable', maskedTail: '' })).toContain(
      '没能读出存着的密钥',
    );
    expect(keyStateText({ state: 'available', maskedTail: '1234' })).toBe('密钥已存 ····1234');
  });

  it('壳给的末四位带着遮挡点，读进来只留末四位，不叠两层遮挡', () => {
    const view = listViewFrom({
      services: [],
      keys: { anthropic: { state: 'available', maskedTail: '••••9876' } },
    });
    expect(view.keys['anthropic']?.maskedTail).toBe('9876');
    expect(keyStateText(view.keys['anthropic'])).toBe('密钥已存 ····9876');
  });
});
