/**
 * 覆盖：任务中心查已结束的件（task_list 按状态筛、翻页；query_task 查一件已通过的件）。
 * 假任务中心照真后台的取数规矩回：广播里只带未结束的件和 finishedTotal，
 * 已结束的件按页给摘要，单件按编号给全字段，回执只放在 results[requestId] 里。
 */
import { describe, expect, it } from 'vitest';
import { isTaskMcpCommand } from '@feng/contracts';
import { createMcpServer } from './core.mjs';

/** 一条回包：只带任务中心那一截状态。 */
function stateReply(center) {
  return { states: { 'task-board/state': { state: { center } } } };
}

/**
 * 假任务中心：几千件已结束的件，外加一件已通过的 t1858 和一件在做的。
 * 记下每次 lookup 的入参，用来断言没人再去要全量。
 */
function fakeBoard({ finished = 3000 } = {}) {
  const tasks = [];
  for (let i = 1; i <= finished; i += 1) {
    const id = `t${1000 + i}`;
    if (id === 't1858') continue;
    const accepted = i % 2 === 0;
    tasks.push({
      id,
      parentId: '',
      title: `旧活 ${id}`,
      taskType: '开发',
      status: accepted ? 'accepted' : 'cancelled',
      statusLabel: accepted ? '已完成' : '已作废',
      version: 1,
      order: i,
      createdAt: i,
      updatedAt: 1_700_000_000_000 + i,
      finishedAt: 1_700_000_000_000 + i,
      claim: { memberId: 'm1' },
      blocked: false,
    });
  }
  // 一件已通过的活：带正文、交回和验收，query_task 要能拿到。
  tasks.push({
    id: 't1858',
    parentId: '',
    title: '修好已结束的件查不到',
    taskType: '开发',
    status: 'accepted',
    statusLabel: '已完成',
    version: 3,
    order: 1858,
    createdAt: 1858,
    updatedAt: 1_700_000_900_000,
    finishedAt: 1_700_000_900_000,
    claim: { memberId: 'm2' },
    blocked: false,
    goal: '按状态筛能列出已结束的件',
    steps: ['改后台按页取', '改 MCP 按页取'],
    verify: 'vitest run plugins/dispatch/mcp',
    submission: { summary: '改完并跑过单测', files: ['plugins/dispatch/mcp/core.mjs'] },
    review: { note: '验收通过：分页和单件都查得到', by: 'main-brain' },
  });
  // 一件在做的：广播里带着它。
  tasks.push({
    id: 't9000',
    parentId: '',
    title: '在做的活',
    taskType: '开发',
    status: 'open',
    statusLabel: '待领',
    version: 1,
    order: 9000,
    createdAt: 9000,
    updatedAt: 1_800_000_000_000,
    claim: null,
    blocked: false,
  });
  const active = tasks.filter((task) => task.status !== 'accepted' && task.status !== 'cancelled');
  const lookups = [];
  const sendCommand = async (command) => {
    const payload = command?.payload ?? {};
    // 取件的命令借 op: 'state' 这条只读通道过管道，action 仍是 lookup：先按 action 认。
    // 管道那一头会先校验这条命令，过不了当场回失败、到不了插件：这里照管道的规矩先查一遍。
    if (payload.action === 'lookup' && !isTaskMcpCommand({ ...command, type: 'plugin:event' })) {
      throw new Error('管道会拒这条取件命令');
    }
    // query_task 发的是 op: 'state' 的只读快照，没有 action。
    if (payload.action !== 'lookup' && (payload.op === 'state' || payload.action === 'state')) {
      // 在线广播：只有未结束的件 + finishedTotal，已结束的件一件都不带。
      return stateReply({
        tasks: active,
        finishedTotal: tasks.length - active.length,
        events: [],
        paused: false,
        lastResult: null,
        results: {},
      });
    }
    if (payload.action !== 'lookup') {
      throw new Error(`没这条动作：${String(payload.action ?? payload.op)}`);
    }
    const input = payload.input ?? {};
    lookups.push(input);
    const wanted = Array.isArray(input.taskIds) ? input.taskIds : null;
    let receipt;
    if (wanted !== null) {
      receipt = {
        requestId: payload.requestId,
        action: 'lookup',
        ok: true,
        error: '',
        total: wanted.length,
        tasks: tasks.filter((task) => wanted.includes(task.id)),
      };
    } else {
      const status = typeof input.status === 'string' ? input.status : '';
      const offset = Math.max(0, Math.floor(Number(input.offset) || 0));
      const limit = Math.min(200, Math.max(1, Math.floor(Number(input.limit) || 50)));
      const matched = tasks
        .filter((task) => status === '' || task.status === status)
        .sort((a, b) => a.order - b.order);
      const ended = matched
        .filter((task) => task.status === 'accepted' || task.status === 'cancelled')
        .sort((a, b) => b.finishedAt - a.finishedAt);
      const open = matched.filter(
        (task) => !(task.status === 'accepted' || task.status === 'cancelled'),
      );
      const ordered = [...open, ...ended];
      receipt = {
        requestId: payload.requestId,
        action: 'lookup',
        ok: true,
        error: '',
        offset,
        pageSize: limit,
        total: ordered.length,
        finishedTotal: tasks.length - active.length,
        tasks: ordered.slice(offset, offset + limit).map((task) => ({
          id: task.id,
          parentId: task.parentId,
          title: task.title,
          taskType: task.taskType,
          status: task.status,
          statusLabel: task.statusLabel,
          version: task.version,
          blocked: task.blocked === true,
          claim: task.claim === null ? null : { memberId: task.claim.memberId },
          updatedAt: task.updatedAt,
          finishedAt: task.finishedAt ?? null,
          container: false,
        })),
      };
    }
    // 只放进 results 槽：lastResult 被别的命令顶掉时也得认得到自己这次。
    return stateReply({
      tasks: active,
      finishedTotal: tasks.length - active.length,
      events: [],
      paused: false,
      lastResult: { requestId: '别人的请求', action: 'state', ok: true, error: '' },
      results: { [payload.requestId]: receipt },
    });
  };
  return { tasks, sendCommand, lookups };
}

async function ready(options) {
  const server = createMcpServer(options);
  await server.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't' } },
  });
  await server.handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' });
  return server;
}

async function call(server, name, args) {
  const reply = await server.handleMessage({
    jsonrpc: '2.0',
    id: 9,
    method: 'tools/call',
    params: { name, arguments: args },
  });
  return { isError: reply.result.isError, value: JSON.parse(reply.result.content[0].text) };
}

describe('任务中心查已结束的件', () => {
  it('几千件已结束时按通过筛能列出、能翻页，且不去要全量', async () => {
    const board = fakeBoard({ finished: 3000 });
    const server = await ready({ sendCommand: board.sendCommand, pushStream: false });
    const first = await call(server, 'task_list', { status: 'accepted', limit: 50 });
    expect(first.isError).toBe(false);
    const acceptedTotal = board.tasks.filter((task) => task.status === 'accepted').length;
    expect(first.value.total).toBe(acceptedTotal);
    expect(first.value.tasks).toHaveLength(50);
    expect(first.value.hasMore).toBe(true);
    expect(first.value.tasks.every((task) => task.status === 'accepted')).toBe(true);

    const second = await call(server, 'task_list', {
      status: 'accepted',
      limit: 50,
      cursor: first.value.nextCursor,
    });
    expect(second.isError).toBe(false);
    expect(second.value.tasks).toHaveLength(50);
    // 两页不重样：翻页是往后翻，不是老看第一页。
    const firstIds = new Set(first.value.tasks.map((task) => task.id));
    expect(second.value.tasks.some((task) => firstIds.has(task.id))).toBe(false);
    expect(second.value.total).toBe(acceptedTotal);

    // 每次 lookup 都带 offset/limit 或编号：没人再要整份任务表。
    expect(board.lookups.length).toBeGreaterThan(0);
    for (const input of board.lookups) {
      const paged = typeof input.offset === 'number' && typeof input.limit === 'number';
      const byId = Array.isArray(input.taskIds);
      expect(paged || byId).toBe(true);
    }
  });

  it('作废的件同样按页筛得出', async () => {
    const board = fakeBoard({ finished: 3000 });
    const server = await ready({ sendCommand: board.sendCommand, pushStream: false });
    const { isError, value } = await call(server, 'task_list', { status: 'cancelled', limit: 20 });
    expect(isError).toBe(false);
    expect(value.tasks).toHaveLength(20);
    expect(value.tasks.every((task) => task.status === 'cancelled')).toBe(true);
    expect(value.total).toBe(board.tasks.filter((task) => task.status === 'cancelled').length);
  });

  it('不带状态看整张板：未结束的在前，已结束的按结束时刻往后排', async () => {
    const board = fakeBoard({ finished: 3000 });
    const server = await ready({ sendCommand: board.sendCommand, pushStream: false });
    const { isError, value } = await call(server, 'task_list', { limit: 10 });
    expect(isError).toBe(false);
    expect(value.total).toBe(board.tasks.length);
    expect(value.tasks[0].id).toBe('t9000');
    expect(value.tasks[0].status).toBe('open');
    // 已结束的按结束时刻新的在前。
    expect(value.tasks[1].id).toBe('t1858');
    expect(value.hasMore).toBe(true);
  });

  it('query_task 查已通过的 t1858 能回正文、交回和验收', async () => {
    const board = fakeBoard({ finished: 3000 });
    const server = await ready({ sendCommand: board.sendCommand, pushStream: false });
    const { isError, value } = await call(server, 'query_task', { taskId: 't1858' });
    expect(isError).toBe(false);
    expect(value.task.id).toBe('t1858');
    expect(value.task.goal).toBe('按状态筛能列出已结束的件');
    expect(value.task.steps).toEqual(['改后台按页取', '改 MCP 按页取']);
    expect(value.task.submission.summary).toBe('改完并跑过单测');
    expect(value.task.review.note).toBe('验收通过：分页和单件都查得到');
    expect(value.status).toBe('accepted');
    // 单件是按编号取的，没有拉全量。
    expect(board.lookups.every((input) => Array.isArray(input.taskIds))).toBe(true);
  });

  it('老服务端不认按页取和状态筛选：回执没有 finishedTotal 就在本地筛、本地切页', async () => {
    // 老后台：广播照旧只带未结束的件和 finishedTotal，lookup 却回整份，status / offset / limit 都不认。
    const tasks = [
      {
        id: 't1',
        parentId: '',
        title: '甲',
        status: 'open',
        order: 1,
        updatedAt: 10,
        finishedAt: null,
        claim: null,
      },
      {
        id: 't2',
        parentId: '',
        title: '乙',
        status: 'accepted',
        order: 2,
        updatedAt: 20,
        finishedAt: 20,
        claim: null,
      },
      {
        id: 't3',
        parentId: '',
        title: '丙',
        status: 'cancelled',
        order: 3,
        updatedAt: 30,
        finishedAt: 30,
        claim: null,
      },
      {
        id: 't4',
        parentId: '',
        title: '丁',
        status: 'accepted',
        order: 4,
        updatedAt: 40,
        finishedAt: 40,
        claim: null,
      },
    ];
    const active = tasks.filter((task) => task.status === 'open');
    const sendCommand = async (command) => {
      const payload = command?.payload ?? {};
      // 取件的命令借 op: 'state' 这条只读通道过管道，action 仍是 lookup：先按 action 认。
      if (payload.action !== 'lookup' && (payload.op === 'state' || payload.action === 'state')) {
        return stateReply({
          tasks: active,
          finishedTotal: 3,
          events: [],
          paused: false,
          lastResult: null,
          results: {},
        });
      }
      return stateReply({
        tasks: active,
        finishedTotal: 3,
        events: [],
        paused: false,
        lastResult: {
          requestId: payload.requestId,
          action: 'lookup',
          ok: true,
          error: '',
          total: tasks.length,
          tasks,
        },
        results: {},
      });
    };
    const server = await ready({ sendCommand, pushStream: false });
    const first = await call(server, 'task_list', { status: 'accepted', limit: 1 });
    expect(first.isError).toBe(false);
    // 整份里筛出两件已通过的，按结束时刻新的在前；一件一页。
    expect(first.value.total).toBe(2);
    expect(first.value.tasks.map((task) => task.id)).toEqual(['t4']);
    const second = await call(server, 'task_list', {
      status: 'accepted',
      limit: 1,
      cursor: first.value.nextCursor,
    });
    expect(second.value.tasks.map((task) => task.id)).toEqual(['t2']);
    // 整张板也照旧：未结束的在前，已结束的按结束时刻新的在前。
    const all = await call(server, 'task_list', { limit: 10 });
    expect(all.value.tasks.map((task) => task.id)).toEqual(['t1', 't4', 't3', 't2']);
  });

  it('按编号查一件不存在的件照旧报没有，不静默当空', async () => {
    const board = fakeBoard({ finished: 3000 });
    const server = await ready({ sendCommand: board.sendCommand, pushStream: false });
    const { isError, value } = await call(server, 'query_task', { taskId: 't999999' });
    expect(isError).toBe(true);
    expect(value.error).toContain('任务中心没有 t999999');
  });
});
