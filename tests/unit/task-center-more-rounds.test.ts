import { describe, expect, it } from 'vitest';
import {
  accept,
  claim,
  createCenter,
  edit,
  publish,
  submit,
} from '../../plugins/task-board/center.mjs';
import { createMcpServer } from '../../plugins/dispatch/mcp/core.mjs';

const scheduler = { role: 'scheduler' as const, memberId: 'main-brain' };
const dispatcher = { role: 'dispatcher' as const };
const NOW = 1_700_000_000_000;

type Rpc = Record<string, unknown>;

/** 造一个分组：下级全通过，分组仍停在 open（moreRounds 挡住了自动收口）。 */
function groupWithChildrenDone() {
  const center = createCenter();
  const parent = publish(
    center,
    scheduler,
    { title: '看门狗分组', container: true, moreRounds: true },
    NOW,
  );
  expect(parent.error).toBe('');
  const parentId = parent.task!.id;
  const child = publish(
    center,
    scheduler,
    {
      parentId,
      title: '下级活',
      goal: '做完',
      repoPath: 'D:/仓库',
      writeScope: ['a'],
      steps: ['改 a'],
      verify: '检查 a',
    },
    NOW,
  );
  expect(child.error).toBe('');
  const childId = child.task!.id;
  expect(
    claim(center, dispatcher, { taskId: childId, memberId: 'feng', sessionId: 's1' }, NOW).ok,
  ).toBe(true);
  expect(submit(center, dispatcher, { taskId: childId, changedFiles: [] }, NOW).error).toBe('');
  expect(accept(center, scheduler, { taskId: childId }, NOW).error).toBe('');
  expect(center.tasks.get(parentId)?.status).toBe('open');
  return { center, parentId };
}

describe('还有下一轮的分组：最后一轮用 task_edit 改回 false 能收', () => {
  it('下级全通过后改回 false，分组当场通过、改动进 changed 交给存档写库', () => {
    const { center, parentId } = groupWithChildrenDone();
    const result = edit(
      center,
      scheduler,
      { taskId: parentId, changes: { moreRounds: false }, note: '最后一轮做完了' },
      NOW,
    );
    expect(result.error).toBe('');
    expect(center.tasks.get(parentId)?.status).toBe('accepted');
    expect(center.tasks.get(parentId)?.moreRounds).toBe(false);
    expect(result.changed).toContain(parentId);
    expect(result.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ taskId: parentId, kind: 'accepted' }),
      ]) as unknown,
    );
  });

  it('内存里被旧路径误标成通过、还没落库的分组，改回 false 也不再被「已经完成」拦住', () => {
    const { center, parentId } = groupWithChildrenDone();
    // 复现 t1751：库里是 open，内存里却是 accepted；旧守卫直接拒改，两边永远对不上。
    center.tasks.get(parentId)!.status = 'accepted';
    const result = edit(
      center,
      scheduler,
      { taskId: parentId, changes: { moreRounds: false }, note: '按库里的真状态收掉' },
      NOW,
    );
    expect(result.error).toBe('');
    expect(result.ok).toBe(true);
    expect(center.tasks.get(parentId)?.moreRounds).toBe(false);
    // 这次改动进 changed，存档据此写库，内存和库一致。
    expect(result.changed).toContain(parentId);
  });

  it('没标 moreRounds 的已通过件照旧不能改', () => {
    const center = createCenter();
    const made = publish(
      center,
      scheduler,
      {
        title: '普通件',
        goal: '做完',
        repoPath: 'D:/仓库',
        writeScope: ['a'],
        steps: ['改 a'],
        verify: '检查 a',
      },
      NOW,
    );
    const id = made.task!.id;
    claim(center, dispatcher, { taskId: id, memberId: 'feng', sessionId: 's2' }, NOW);
    submit(center, dispatcher, { taskId: id, changedFiles: [] }, NOW);
    expect(accept(center, scheduler, { taskId: id }, NOW).error).toBe('');
    const result = edit(
      center,
      scheduler,
      { taskId: id, changes: { moreRounds: false }, note: '再改一次' },
      NOW,
    );
    expect(result.error).toContain('已经');
    expect(result.ok).toBe(false);
  });
});

describe('query_task 的 result 只给已结束的件', () => {
  /** 假管道回包：广播里带上这些任务；不带 finishedTotal，不走 lookup。 */
  async function serverFor(tasks: Rpc[]) {
    const server = createMcpServer({
      sendCommand: () =>
        Promise.resolve({
          states: {
            'task-board/state': {
              state: {
                center: { tasks, events: [], paused: false, schedulerSeenAt: NOW },
              },
            },
          },
        }),
      pushStream: false,
    });
    await server.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18' },
    });
    await server.handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' });
    return server;
  }

  async function query(taskId: string, tasks: Rpc[]) {
    const server = await serverFor(tasks);
    const reply = await server.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'query_task', arguments: { taskId } },
    });
    const envelope = reply as { result?: { content?: { text?: string }[] } };
    return JSON.parse(envelope.result?.content?.[0]?.text ?? '{}') as Rpc;
  }

  it('排队中、进行中的件回状态中文名，不写「已完成」', async () => {
    const open = await query('t-open', [
      { id: 't-open', title: '排队', status: 'open', updatedAt: NOW },
    ]);
    expect(open['result']).toBe('排队中');
    const doing = await query('t-doing', [
      { id: 't-doing', title: '在做', status: 'claimed', updatedAt: NOW },
    ]);
    expect(doing['result']).toBe('进行中');
  });

  it('待验收、已通过的件仍给交回摘要或验收意见', async () => {
    const submitted = await query('t-sub', [
      {
        id: 't-sub',
        title: '已交回',
        status: 'submitted',
        submission: { summary: '改完并跑过单测' },
        updatedAt: NOW,
      },
    ]);
    expect(submitted['result']).toBe('改完并跑过单测');
    const accepted = await query('t-done', [
      {
        id: 't-done',
        title: '已验收',
        status: 'accepted',
        review: { note: '验收通过：都好了' },
        updatedAt: NOW,
      },
    ]);
    expect(accepted['result']).toBe('验收通过：都好了');
  });
});
