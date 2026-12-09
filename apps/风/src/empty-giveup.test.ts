// 空回复催满后的收尾判定：空回催满走放回重派、原因写明模型名；没做完照旧卡住、做完照常交回。
import { describe, expect, it } from 'vitest';
import { decideSettle, emptyReplyRequeueReason } from './empty-giveup.ts';

const base = {
  finished: false,
  statusLine: '',
  firstLine: '',
  unfinishedReason: null,
  replyPreview: '',
  stoppedByBudget: false,
  stoppedByCompaction: false,
  stoppedByIdleTimeout: false,
  stoppedBySuperior: false,
  stoppedByEmptyReply: false,
  emptyReplyModel: '',
  idleTimeoutReason: '空闲超时中断',
  superiorStopReason: '上级叫停',
  modelGiveUpText: null,
};

describe('空回复催满的收尾判定', () => {
  it('空回复催满：放回重派，原因写明是哪个模型连着回空', () => {
    const decision = decideSettle({
      ...base,
      stoppedByEmptyReply: true,
      emptyReplyModel: 'deepseek-v4.1-flash-1017',
    });
    expect(decision).toEqual({
      action: 'requeue',
      reason: '模型连着回空（deepseek-v4.1-flash-1017），没做出东西，放回重派',
    });
  });

  it('空回复催满的放回原因文案带模型名', () => {
    expect(emptyReplyRequeueReason('deepseek-v4.1-flash-1017')).toBe(
      '模型连着回空（deepseek-v4.1-flash-1017），没做出东西，放回重派',
    );
  });

  it('空回复催满时即使交回写了「状态：没做完：…」也仍按中断放回重派', () => {
    const decision = decideSettle({
      ...base,
      stoppedByEmptyReply: true,
      emptyReplyModel: 'deepseek-v4.1-flash-1017',
      statusLine: '状态：没做完：等数据',
      unfinishedReason: '等数据',
      firstLine: '状态：没做完：等数据',
    });
    expect(decision).toEqual({
      action: 'requeue',
      reason: '模型连着回空（deepseek-v4.1-flash-1017），没做出东西，放回重派',
    });
  });

  it('没写状态行、又不归程序判出的中断：照旧卡住，原因附回复前 200 字', () => {
    const decision = decideSettle({ ...base, replyPreview: '说了两句无关的' });
    expect(decision).toEqual({
      action: 'stuck',
      reason: '交回没写状态行，请主助手看会话记录：说了两句无关的',
    });
  });

  it('写了「状态：没做完：…」的照旧卡住，原因写冒号后那段', () => {
    const decision = decideSettle({
      ...base,
      statusLine: '状态：没做完：等依赖装好',
      unfinishedReason: '等依赖装好',
    });
    expect(decision).toEqual({ action: 'stuck', reason: '等依赖装好' });
  });

  it('做完的照旧交回，摘要带状态行', () => {
    const decision = decideSettle({ ...base, finished: true, statusLine: '状态：做完' });
    expect(decision).toEqual({ action: 'submit', summary: '状态：做完' });
  });
});
