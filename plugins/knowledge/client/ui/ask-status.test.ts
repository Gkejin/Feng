import { describe, expect, it } from 'vitest';
import { askStatusLine, MODEL_SERVICES_TARGET, semanticNote } from './ask-status';

// 资料库问答搜索框下那一行：进页就写现在按什么方式找，搜完换成这次回包的话；只有没开按意思找时带去设置的按钮。
describe('进页时只查状态问到的三种', () => {
  it('没开：只按字面找，带「去设置 > 模型服务」', () => {
    expect(askStatusLine({ state: 'off' }, false)).toEqual({
      text: '现在只按字面找，没开按意思找。',
      toSettings: true,
    });
  });

  it('正在整理：照整理进度那句写，不带按钮', () => {
    expect(askStatusLine({ state: 'indexing', done: 30, total: 120 }, false)).toEqual({
      text: semanticNote({ state: 'indexing', done: 30, total: 120 }),
      toSettings: false,
    });
  });

  it('已开：按字面和按意思一起找，不带按钮', () => {
    expect(askStatusLine({ state: 'ready', total: 0 }, false)).toEqual({
      text: '按字面和按意思一起找。',
      toSettings: false,
    });
  });

  it('还没问到就不出这一行', () => {
    expect(askStatusLine(null, false)).toBeNull();
    expect(askStatusLine(null, true)).toBeNull();
  });
});

describe('搜完以后换成回包的四种', () => {
  it('没开：照回包那句写，同样带去设置的按钮', () => {
    const line = askStatusLine({ state: 'off' }, true);
    expect(line?.text).toBe(semanticNote({ state: 'off' }));
    expect(line?.text).toContain('资料库按意思找用的模型');
    expect(line?.toSettings).toBe(true);
  });

  it('整理完、正在整理、没能按意思找：各写各的，都不带按钮', () => {
    const ready = askStatusLine({ state: 'ready', total: 120 }, true);
    const indexing = askStatusLine({ state: 'indexing', done: 30, total: 120 }, true);
    const failed = askStatusLine({ state: 'failed', reason: '密钥不对' }, true);

    expect(ready?.text).toContain('120 段');
    expect(indexing?.text).toContain('30/120');
    expect(failed?.text).toContain('密钥不对');
    expect(new Set([ready?.text, indexing?.text, failed?.text]).size).toBe(3);
    expect([ready, indexing, failed].every((line) => line?.toSettings === false)).toBe(true);
  });
});

describe('去设置的落点', () => {
  it('跟体检卡去模型服务同一个落点和按钮字', () => {
    expect(MODEL_SERVICES_TARGET).toEqual({
      label: '去设置 > 模型服务',
      targetId: 'models.services',
    });
  });
});
