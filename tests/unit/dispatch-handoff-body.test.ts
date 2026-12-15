import { describe, expect, it } from 'vitest';
import { handoffBodyOf } from '../../plugins/dispatch/delivery.mjs';

describe('交回正文去掉交回格式', () => {
  it('去掉思考段、行首状态行（加粗、列表写法）和说法提醒那一段', () => {
    const text = [
      '<think>想一下</think>说法提醒：卡里没写时区，',
      '按本机时间。',
      '',
      '- **状态：做完**（没改文件，没有提交号）',
      '到点触发了 22:11',
    ].join('\n');
    expect(handoffBodyOf(text)).toBe('到点触发了 22:11');
  });

  it('代码块里的状态行和说法提醒原样留', () => {
    const text = ['结果如下', '```', '状态：做完', '说法提醒：别动', '```'].join('\n');
    expect(handoffBodyOf(text)).toBe(text);
  });

  it('句中的「状态」不动；全是格式回空串', () => {
    expect(handoffBodyOf('任务状态：已同步到看板')).toBe('任务状态：已同步到看板');
    expect(handoffBodyOf('状态：做完\n\n')).toBe('');
    expect(handoffBodyOf(undefined)).toBe('');
  });
});
