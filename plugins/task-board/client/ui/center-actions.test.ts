/**
 * 右栏的「停下」：走派活命令 stopTask，发出去算发成功；没发出去要带回原话并记日志。
 * 停住的件「接着做」走 center 命令 release，认同一 requestId 的回执。
 */
import { describe, expect, it, vi } from 'vitest';
import type { PluginHost } from '@host';
import {
  centerReplyOf,
  exportReport,
  fetchReport,
  lookupTasks,
  releaseTask,
  reportFileOf,
  reportMemberName,
  sendFailureReason,
  withNextStep,
  setAutoDispatch,
  stopTask,
} from './center-actions';

function fakeHost() {
  const command = vi.fn<(op: string, payload: Record<string, unknown>) => Promise<unknown>>();
  const error = vi.fn();
  const host = { dispatch: { command }, log: { error } } as unknown as PluginHost;
  return { host, command, error };
}

function fakeCenterHost() {
  let receive: ((event: unknown) => void) | null = null;
  const command = vi.fn<(payload: Record<string, unknown>) => Promise<void>>();
  command.mockResolvedValue(undefined);
  const error = vi.fn();
  const host = {
    events: {
      on: (_type: string, listener: (event: unknown) => void) => {
        receive = listener;
        return () => undefined;
      },
    },
    backend: { command },
    log: { error },
  } as unknown as PluginHost;
  return { host, command, error, receive: () => receive };
}

describe('停下在跑的', () => {
  it('发的是派活 stopTask，带上件和会话；发出去就算发成功', async () => {
    const { host, command, error } = fakeHost();
    command.mockResolvedValue(undefined);
    await expect(stopTask(host, 't1', 's1')).resolves.toEqual({ ok: true, reply: {} });
    expect(command).toHaveBeenCalledTimes(1);
    expect(command).toHaveBeenCalledWith('stopTask', { taskId: 't1', sessionId: 's1' });
    expect(error).not.toHaveBeenCalled();
  });

  it('命令没发出去时带回报错原话，并在日志里记一笔', async () => {
    const { host, command, error } = fakeHost();
    command.mockRejectedValue(new Error('风的后台服务暂时无法响应操作'));
    await expect(stopTask(host, 't1', 's1')).resolves.toEqual({
      ok: false,
      reason: '风的后台服务暂时无法响应操作',
    });
    expect(error).toHaveBeenCalledTimes(1);
  });
});

describe('停下的件接着做', () => {
  it('发的是 center 命令 release，带上件；同 requestId 的回执认下来', async () => {
    const { host, command, receive } = fakeCenterHost();
    const pending = releaseTask(host, 't1');
    expect(command).toHaveBeenCalledTimes(1);
    const payload = command.mock.calls[0]?.[0];
    expect(payload).toMatchObject({ op: 'center', action: 'release' });
    expect(payload?.['input']).toEqual({ taskId: 't1' });
    const requestId = payload?.['requestId'];
    expect(typeof requestId).toBe('string');
    const listener = receive();
    expect(listener).not.toBeNull();
    (listener as (event: unknown) => void)({
      type: 'task-board/state',
      state: {
        center: {
          lastResult: { requestId, ok: true, done: true },
        },
      },
    });
    await expect(pending).resolves.toEqual({
      ok: true,
      reply: { requestId, ok: true, done: true },
    });
  });
});

describe('「自动派给成员」开关', () => {
  it('关掉发 center 的 pause 带 requestId；后端拒了把原因带回来，不当成办成了', async () => {
    const { host, command, receive } = fakeCenterHost();
    const pending = setAutoDispatch(host, false);
    const payload = command.mock.calls[0]?.[0];
    expect(payload).toMatchObject({ op: 'center', action: 'pause' });
    const requestId = payload?.['requestId'];
    expect(typeof requestId).toBe('string');
    (receive() as (event: unknown) => void)({
      type: 'task-board/state',
      state: { center: { lastResult: { requestId, ok: false, error: '只有指挥能关' } } },
    });
    await expect(pending).resolves.toEqual({ ok: false, reason: '只有指挥能关' });
  });

  it('打开发的是 resume', () => {
    const { host, command } = fakeCenterHost();
    void setAutoDispatch(host, true);
    expect(command.mock.calls[0]?.[0]).toMatchObject({ op: 'center', action: 'resume' });
  });
});

type Listener = (event: unknown) => void;

/** 照后端的样子推一份回执：放进 results，lastResult 换成别的命令的，证明是按编号认的。 */
function reply(listener: Listener | null, requestId: unknown, body: Record<string, unknown>) {
  if (listener === null) throw new Error('还没挂上收状态的监听');
  listener({
    type: 'task-board/state',
    state: {
      center: {
        lastResult: { requestId: 'center-别的命令', ok: true },
        results: { [String(requestId)]: { requestId, action: 'report', ...body } },
      },
    },
  });
}

describe('导出报告：点了才要全文', () => {
  it('点导出发 center 的 report，带 kind 和 requestId', () => {
    const { host, command } = fakeCenterHost();
    void fetchReport(host, 'changes');
    expect(command).toHaveBeenCalledTimes(1);
    const payload = command.mock.calls[0]?.[0];
    expect(payload).toMatchObject({ op: 'center', action: 'report', input: { kind: 'changes' } });
    expect(typeof payload?.['requestId']).toBe('string');
  });

  it('回执到了就存成文件，汇总的文件名和内容和以前一样', async () => {
    const { host, command, receive } = fakeCenterHost();
    const save = vi.fn();
    const pending = exportReport(host, 'handoff', save);
    reply(receive(), command.mock.calls[0]?.[0]?.['requestId'], {
      ok: true,
      error: '',
      kind: 'handoff',
      report: '# 全部任务汇总',
    });
    await expect(pending).resolves.toBe('');
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith('风-全部任务汇总.md', '# 全部任务汇总');
  });

  it('日报按回执里带的文件名存', async () => {
    const { host, command, receive } = fakeCenterHost();
    const save = vi.fn();
    const pending = exportReport(host, 'diary', save);
    reply(receive(), command.mock.calls[0]?.[0]?.['requestId'], {
      ok: true,
      error: '',
      kind: 'diary',
      report: { date: '2026-12-09', filename: '风-日记-2026-12-09.md', text: '今天做了三件' },
    });
    await expect(pending).resolves.toBe('');
    expect(save).toHaveBeenCalledWith('风-日记-2026-12-09.md', '今天做了三件');
  });

  it('任务中心说不行：不存，按钮旁写原因和下一步', async () => {
    const { host, command, receive } = fakeCenterHost();
    const save = vi.fn();
    const pending = exportReport(host, 'changes', save);
    reply(receive(), command.mock.calls[0]?.[0]?.['requestId'], {
      ok: false,
      error: '任务库读不出来',
    });
    await expect(pending).resolves.toBe(
      '没能导出改动清单：任务库读不出来。再点一次「导出改动清单」试试',
    );
    expect(save).not.toHaveBeenCalled();
  });

  it('15 秒没等到回执：不存，写任务中心一直没回话', async () => {
    vi.useFakeTimers();
    try {
      const { host } = fakeCenterHost();
      const save = vi.fn();
      const pending = exportReport(host, 'diary', save);
      await vi.advanceTimersByTimeAsync(15_000);
      await expect(pending).resolves.toBe('没能导出今日工作记录：任务中心一直没回话，再试一次');
      expect(save).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('回执先按 results 里的编号认，lastResult 换成别人的也认得出', () => {
    const event = {
      state: {
        center: {
          lastResult: { requestId: 'b', ok: true },
          results: { a: { requestId: 'a', ok: true, report: '甲' } },
        },
      },
    };
    expect(centerReplyOf(event, 'a')).toEqual({
      ok: true,
      reply: { requestId: 'a', ok: true, report: '甲' },
    });
    expect(centerReplyOf(event, 'b')).toEqual({ ok: true, reply: { requestId: 'b', ok: true } });
    expect(centerReplyOf(event, 'c')).toBeNull();
  });

  it('回执里缺正文算没拿到；日报没给文件名用默认的', () => {
    expect(reportFileOf('handoff', undefined)).toEqual({
      ok: false,
      reason: '任务中心返回的「导出全部任务汇总」缺了正文',
    });
    expect(reportFileOf('diary', { filename: '风-日记.md' })).toEqual({
      ok: false,
      reason: '任务中心返回的「导出今日工作记录」缺了正文',
    });
    expect(reportFileOf('diary', { filename: ' ', text: '今天' })).toEqual({
      ok: true,
      filename: '风-今日工作记录.md',
      text: '今天',
    });
  });
});

describe('按编号取任务', () => {
  it('发 center 的 lookup 带编号；回执里的件解析出来', async () => {
    const { host, command, receive } = fakeCenterHost();
    const pending = lookupTasks(host, ['t1']);
    const payload = command.mock.calls[0]?.[0];
    expect(payload).toMatchObject({ op: 'center', action: 'lookup', input: { taskIds: ['t1'] } });
    const requestId = payload?.['requestId'];
    const listener = receive();
    if (listener === null) throw new Error('还没挂上收状态的监听');
    listener({
      type: 'task-board/state',
      state: {
        center: {
          results: {
            [String(requestId)]: {
              requestId,
              action: 'lookup',
              ok: true,
              tasks: [{ id: 't1', title: '早上整理待办', status: 'accepted' }],
            },
          },
        },
      },
    });
    const result = await pending;
    expect(result.ok && result.tasks.map((task) => task.id)).toEqual(['t1']);
  });

  it('一个编号都没给时不发命令（后端没给编号会回整张板）', async () => {
    const { host, command } = fakeCenterHost();
    await expect(lookupTasks(host, [])).resolves.toEqual({ ok: true, tasks: [] });
    expect(command).not.toHaveBeenCalled();
  });
});

describe('命令发不出去时写的原因', () => {
  it('外壳拒了：原因照拒绝原文写，只留第一行、去掉 Electron 包的前缀', async () => {
    const { host, command } = fakeCenterHost();
    command.mockRejectedValue(
      new Error(
        "Error invoking remote method 'host:plugin-command': Error: 任务中心里界面能做的只有：state、pause\n    at handler",
      ),
    );
    await expect(setAutoDispatch(host, true)).resolves.toEqual({
      ok: false,
      reason: '任务中心里界面能做的只有：state、pause',
    });
  });

  it('什么消息都没带：才写「任务中心没连上」', async () => {
    const { host, command } = fakeCenterHost();
    command.mockRejectedValue(new Error(''));
    await expect(setAutoDispatch(host, true)).resolves.toEqual({
      ok: false,
      reason: '任务中心没连上',
    });
    expect(sendFailureReason(undefined)).toBe('任务中心没连上');
  });
});

describe('工作统计里的成员名和报错的下一步', () => {
  it('统计行和执行人同一套认法：认得的换名字，主助手自做、未派原样，认不出的写原编号', () => {
    const labelOf = (id: string): string => (id === 'claude' ? 'Claude Code' : id);
    expect(reportMemberName('claude', labelOf)).toBe('Claude Code');
    expect(reportMemberName('主助手自做', labelOf)).toBe('主助手自做');
    expect(reportMemberName('未派', labelOf)).toBe('未派');
    expect(reportMemberName('scheduler', labelOf)).toBe('主助手');
    // 两个认不出的成员各写各的编号，不并成两行「未知成员」。
    expect(reportMemberName('member-a', labelOf)).toBe('member-a');
    expect(reportMemberName('member-b', labelOf)).toBe('member-b');
  });

  it('报错补一句下一步；原因里已经说了怎么办就不重复', () => {
    expect(withNextStep('没能停下', '成员没回话。', '再点一次「停下」试试')).toBe(
      '没能停下：成员没回话。再点一次「停下」试试',
    );
    expect(withNextStep('没能停下', '任务中心一直没回话，再试一次', '再点一次「停下」试试')).toBe(
      '没能停下：任务中心一直没回话，再试一次',
    );
    expect(withNextStep('没能取消', '', '再点一次')).toBe('没能取消：原因不明。再点一次');
  });
});
