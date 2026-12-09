import { describe, expect, it } from 'vitest';
import type { BaseProcess } from './base-standalone-boot';
import {
  createMcpServer,
  EXECUTOR_TOOL_NAMES,
  SCHEDULER_TOOL_NAMES,
} from '../../plugins/dispatch/mcp/core.mjs';

/** 桥和工具交回的 JSON：已知的几项写出来便于点号读，其余仍是任意值。 */
type Rpc = Record<string, unknown> & {
  text?: string;
  lastActivityAt?: string;
  lastProgressAt?: string;
};

async function ready(options: Record<string, unknown>) {
  const server = createMcpServer(options);
  await server.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18' },
  });
  await server.handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' });
  return server;
}

async function listed(server: Awaited<ReturnType<typeof ready>>): Promise<string[]> {
  const result = (await server.handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' })) as {
    result: { tools: { name: string }[] };
  };
  return result.result.tools.map((tool) => tool.name);
}

async function call(server: Awaited<ReturnType<typeof ready>>, name: string, args: Rpc = {}) {
  const reply = (await server.handleMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name, arguments: args },
  })) as { result?: { content: { text: string }[]; isError: boolean }; error?: unknown };
  return reply;
}

/** 假的基座桥：记下发出的命令，按请求编号回一份带结果的任务清单状态。 */
function bridge(result: (payload: Rpc) => Rpc, center: Rpc = {}) {
  const sent: Rpc[] = [];
  return {
    sent,
    sendCommand: (command: Rpc) => {
      sent.push(command);
      const payload = command['payload'] as Rpc;
      return Promise.resolve({
        plugins: [],
        states: {
          'task-board/state': {
            state: {
              center: {
                tasks: [],
                ...center,
                lastResult: { requestId: payload['requestId'], ...result(payload) },
              },
            },
          },
        },
      });
    },
  };
}

describe('任务中心的 MCP 工具', () => {
  it('辅助蜂群只看得到看任务卡、报卡住、报一声还在做；调度看得到发布、改、验收这些', async () => {
    expect(
      await listed(await ready({ sendCommand: () => Promise.resolve({}), role: 'executor' })),
    ).toEqual([...EXECUTOR_TOOL_NAMES]);
    const scheduler = await listed(await ready({ sendCommand: () => Promise.resolve({}) }));
    expect(scheduler).toEqual(expect.arrayContaining([...SCHEDULER_TOOL_NAMES]));
    expect(scheduler).not.toContain('task_claim');
  });

  it('任务中心 MCP 不带 Gemini 工具：问 Gemini 只走独立连接器', async () => {
    const boss = await ready({ sendCommand: () => Promise.resolve({}) });
    const tools = await listed(boss);
    expect(tools.filter((name) => name.startsWith('gemini'))).toEqual([]);
    for (const name of ['ask', 'result'].map((op) => `gemini_${op}`)) {
      const reply = await call(boss, name, { prompt: '问一句' });
      expect(reply.error).toMatchObject({
        message: `未知工具：${name}。先看 tools/list 里能用的工具`,
      });
    }
  });

  it('心跳、进程退出只在跑活那头：执行者看得到报平安，主会话的工具清单里没有', async () => {
    const executorTools = await listed(
      await ready({ sendCommand: () => Promise.resolve({}), role: 'executor' }),
    );
    expect(executorTools).toContain('task_heartbeat');
    expect(executorTools).not.toContain('task_process_exited');
    const schedulerTools = await listed(await ready({ sendCommand: () => Promise.resolve({}) }));
    expect(schedulerTools).not.toContain('task_heartbeat');
    expect(schedulerTools).not.toContain('task_process_exited');
  });

  it('执行者报平安经管道发到任务中心动作；主会话调进程退出被拒，不列在清单里', async () => {
    const fake = bridge(() => ({ ok: true, error: '' }));
    const server = await ready({
      sendCommand: fake.sendCommand,
      role: 'executor',
      memberId: 'feng',
      sessionId: 's1',
    });
    await call(server, 'task_heartbeat', { doing: '跑长命令' });
    expect(fake.sent.at(-1)?.['payload']).toMatchObject({
      op: 'center',
      action: 'heartbeat',
      actor: { role: 'executor', memberId: 'feng', sessionId: 's1' },
      input: { doing: '跑长命令' },
    });
    const boss = await ready({ sendCommand: () => Promise.resolve({}) });
    const denied = await call(boss, 'task_process_exited', { taskId: 't1', reason: '崩了' });
    expect(denied.error).toMatchObject({
      message: '未知工具：task_process_exited。先看 tools/list 里能用的工具',
    });
  });

  it('辅助蜂群调不了改任务的工具', async () => {
    const server = await ready({
      sendCommand: () => Promise.resolve({}),
      role: 'executor',
      memberId: 'feng',
    });
    const reply = await call(server, 'task_publish', { title: '偷偷发布' });
    expect(reply.error).toMatchObject({
      message: '未知工具：task_publish。先看 tools/list 里能用的工具',
    });
  });

  it('辅助蜂群看任务卡：带上自己的名字、会话和角色，不用写编号，拿回任务卡', async () => {
    const fake = bridge(() => ({
      action: 'current',
      ok: true,
      error: '',
      task: { id: 't1', title: '改甲', status: 'claimed', claim: { memberId: 'feng' } },
      card: '任务 t1：改甲',
    }));
    const server = await ready({
      sendCommand: fake.sendCommand,
      role: 'executor',
      memberId: 'feng',
      sessionId: 's1',
    });
    const reply = await call(server, 'task_card');
    expect(fake.sent[0]).toMatchObject({
      pluginId: 'task-board',
      event: 'task-board/command',
      payload: {
        op: 'center',
        action: 'current',
        actor: { role: 'executor', memberId: 'feng', sessionId: 's1' },
        input: {},
      },
    });
    const value = JSON.parse(reply.result!.content[0]!.text) as Rpc;
    expect(value).toMatchObject({
      ok: true,
      card: '任务 t1：改甲',
      task: { id: 't1', claimedBy: 'feng' },
    });
    expect(reply.result?.isError).toBe(false);
  });

  it('辅助蜂群报卡住只写原因；领和交由派活替它做，工具里没有', async () => {
    const denied = bridge(() => ({ action: 'stuck', ok: false, error: '你手上没有在做的任务' }));
    const server = await ready({
      sendCommand: denied.sendCommand,
      role: 'executor',
      memberId: 'feng',
      sessionId: 's1',
    });
    const reply = await call(server, 'task_stuck', { reason: '缺接口文档' });
    expect(denied.sent[0]).toMatchObject({
      payload: { action: 'stuck', input: { reason: '缺接口文档' } },
    });
    expect(reply.result?.isError).toBe(true);
    expect((await call(server, 'task_claim')).error).toMatchObject({
      message: '未知工具：task_claim。先看 tools/list 里能用的工具',
    });
    expect((await call(server, 'task_submit', { summary: 'x' })).error).toMatchObject({
      message: '未知工具：task_submit。先看 tools/list 里能用的工具',
    });
  });

  it('调度能开关自动派给成员：按调度身份发动作，结果带上当前是否暂停', async () => {
    const pausedBridge = bridge(() => ({ action: 'pause', ok: true, error: '' }), { paused: true });
    const server = await ready({ sendCommand: pausedBridge.sendCommand });
    const pauseReply = await call(server, 'task_pause');
    expect(pausedBridge.sent[0]).toMatchObject({
      payload: { action: 'pause', actor: { role: 'scheduler', memberId: 'main-brain' } },
    });
    const pauseValue = JSON.parse(pauseReply.result!.content[0]!.text) as Rpc;
    expect(pauseValue).toMatchObject({ ok: true, paused: true });
    expect(pauseReply.result?.isError).toBe(false);

    const resumeBridge = bridge(() => ({ action: 'resume', ok: true, error: '' }), {
      paused: false,
    });
    const resumed = await ready({ sendCommand: resumeBridge.sendCommand });
    const resumeReply = await call(resumed, 'task_resume');
    expect(resumeBridge.sent[0]).toMatchObject({ payload: { action: 'resume' } });
    const resumeValue = JSON.parse(resumeReply.result!.content[0]!.text) as Rpc;
    expect(resumeValue).toMatchObject({ ok: true, paused: false });
    expect(resumeReply.result?.isError).toBe(false);
  });

  it('辅助蜂群看不到自动派给成员开关', async () => {
    const executor = await listed(
      await ready({ sendCommand: () => Promise.resolve({}), role: 'executor' }),
    );
    expect(executor).not.toContain('task_pause');
    expect(executor).not.toContain('task_resume');
  });

  it('看门狗处置只给主会话：调度调 task_watch_decision 原样带到任务中心', async () => {
    const executorTools = await listed(
      await ready({ sendCommand: () => Promise.resolve({}), role: 'executor' }),
    );
    expect(executorTools).not.toContain('task_watch_decision');
    const schedulerTools = await listed(await ready({ sendCommand: () => Promise.resolve({}) }));
    expect(schedulerTools).toContain('task_watch_decision');
    const fake = bridge(() => ({ ok: true, error: '' }));
    const server = await ready({ sendCommand: fake.sendCommand });
    const reply = await call(server, 'task_watch_decision', {
      taskId: 't7',
      decision: 'continue',
      extendMs: 60000,
      guidance: '继续跑',
      requeue: false,
      reason: '先看十分钟',
    });
    expect(fake.sent[0]).toMatchObject({
      pluginId: 'task-board',
      event: 'task-board/command',
      payload: {
        op: 'center',
        action: 'watchDecision',
        actor: { role: 'scheduler', memberId: 'main-brain' },
        input: {
          taskId: 't7',
          decision: 'continue',
          extendMs: 60000,
          guidance: '继续跑',
          requeue: false,
          reason: '先看十分钟',
        },
      },
    });
    const value = JSON.parse(reply.result!.content[0]!.text) as Rpc;
    expect(value).toMatchObject({ ok: true });
    expect(reply.result?.isError).toBe(false);
  });

  it('开关的名字统一叫关闭／打开自动派给成员', async () => {
    const server = await ready({ sendCommand: () => Promise.resolve({}) });
    const result = (await server.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
    })) as { result: { tools: { name: string; title: string; description: string }[] } };
    const tools = JSON.stringify(result.result.tools);
    const pause = result.result.tools.find((tool) => tool.name === 'task_pause')!;
    const resume = result.result.tools.find((tool) => tool.name === 'task_resume')!;
    expect(pause.title).toBe('关闭自动派给成员');
    expect(resume.title).toBe('打开自动派给成员');
    expect(pause.description).toContain('关闭自动派给成员');
    expect(resume.description).toContain('打开自动派给成员');
    expect(tools).not.toContain('暂停领活');
    expect(tools).not.toContain('接着领活');
  });

  it('风没开时暂停也按记下处理，回执带着记下后的暂停状态', async () => {
    const fake = bridge(() => ({ action: 'pause', ok: true, error: '', queued: true }), {
      paused: false,
    });
    const server = await ready({ sendCommand: fake.sendCommand });
    const reply = await call(server, 'task_pause');
    const value = JSON.parse(reply.result!.content[0]!.text) as Rpc;
    expect(value).toMatchObject({ ok: true, queued: true, paused: true });
    expect(reply.result?.isError).toBe(false);
  });

  it('发布和改任务的工具都声明 moreRounds，调度能把它带进任务中心', async () => {
    const server = await ready({ sendCommand: () => Promise.resolve({}) });
    const listedTools = (await server.handleMessage({
      jsonrpc: '2.0',
      id: 9,
      method: 'tools/list',
    })) as {
      result: { tools: { name: string; inputSchema: { properties: Record<string, unknown> } }[] };
    };
    const publishTool = listedTools.result.tools.find((item) => item.name === 'task_publish')!;
    expect(publishTool.inputSchema.properties).toHaveProperty('moreRounds');
    const editTool = listedTools.result.tools.find((item) => item.name === 'task_edit')!;
    const changes = editTool.inputSchema.properties['changes'] as {
      properties: Record<string, unknown>;
    };
    expect(changes.properties).toHaveProperty('moreRounds');
    const fake = bridge(() => ({ action: 'publish', ok: true, error: '' }));
    const publisher = await ready({ sendCommand: fake.sendCommand });
    await call(publisher, 'task_publish', { title: '分组', container: true, moreRounds: true });
    const payload = fake.sent[0]!['payload'] as Rpc;
    expect((payload['input'] as Rpc)['moreRounds']).toBe(true);
  });

  it('调度发布时以调度身份发；看任务中心按状态筛', async () => {
    const fake = bridge(() => ({ action: 'state', ok: true, error: '' }), {
      paused: false,
      tasks: [
        { id: 't1', title: '甲', status: 'submitted', claim: null, writeScope: [], attempt: 0 },
        { id: 't2', title: '乙', status: 'open', claim: null, writeScope: [], attempt: 0 },
      ],
    });
    const server = await ready({ sendCommand: fake.sendCommand });
    await call(server, 'task_publish', { title: '甲' });
    expect(fake.sent[0]).toMatchObject({
      payload: { action: 'publish', actor: { role: 'scheduler', memberId: 'main-brain' } },
    });
    const list = JSON.parse(
      (await call(server, 'task_list', { status: 'submitted' })).result!.content[0]!.text,
    ) as {
      tasks: { id: string }[];
    };
    expect(list.tasks.map((task) => task.id)).toEqual(['t1']);
  });

  it('服务端拒收时报清原因和改法：缺字段、自做打勾没写提交号', async () => {
    const { accept, createCenter, publish } = await import('../../plugins/task-board/center.mjs');
    const center = createCenter();
    // 回执照任务中心状态机算：这里要看的就是服务端自己拒绝的理由和改法，不另写一份文案。
    const fake = bridge((payload) => {
      const action = String(payload['action']);
      const actor = (payload['actor'] ?? {}) as unknown as Parameters<typeof publish>[1];
      const input = (payload['input'] ?? {}) as Rpc;
      const now = Date.parse('2025-06-01T00:00:00Z');
      if (action === 'publish') return { ...publish(center, actor, input, now) };
      if (action === 'accept') return { ...accept(center, actor, input, now) };
      return { ok: true, error: '' };
    });
    const server = await ready({ sendCommand: fake.sendCommand });

    const missing = await call(server, 'task_publish', { title: '只写了标题' });
    expect(missing.result?.isError).toBe(true);
    const missingText = missing.result!.content[0]!.text;
    expect(missingText).toContain('任务写得不够清楚，不能发布：缺');
    expect(missingText).toContain('要做成什么');
    expect(missingText).toContain('补齐这些再发布');

    const made = await call(server, 'task_publish', {
      title: '改登录页',
      goal: '登录按钮点了有反应',
      repoPath: 'D:/仓库',
      writeScope: ['src/login'],
      steps: ['改 src/login/Button.tsx 的点击处理', '跑单测'],
      verify: 'npx vitest run src/login',
    });
    expect(made.result?.isError).toBe(false);
    const created = JSON.parse(made.result!.content[0]!.text) as { task: { id: string } };

    const selfDone = await call(server, 'task_accept', { taskId: created.task.id });
    expect(selfDone.result?.isError).toBe(true);
    const selfText = selfDone.result!.content[0]!.text;
    expect(selfText).toContain('自做打勾要在 note 写提交号或文件位置');
    expect(selfText).toContain('例：提交 6b6c197');
  });

  it('自己动手时不填 who 就按调用方身份填，给了 owner 就用 owner', async () => {
    const fake = bridge(() => ({
      action: 'startBySelf',
      ok: true,
      error: '',
      task: { id: 't1', title: '改甲', status: 'claimed' },
    }));
    const scheduler = await ready({ sendCommand: fake.sendCommand });
    await call(scheduler, 'task_start', { taskId: 't1' });
    expect(fake.sent[0]).toMatchObject({
      payload: { action: 'startBySelf', input: { taskId: 't1', who: 'Claude Code' } },
    });

    const derived = bridge(() => ({ action: 'startBySelf', ok: true, error: '' }));
    const member = await ready({ sendCommand: derived.sendCommand, memberId: 'antigravity' });
    await call(member, 'task_start', { taskId: 't2' });
    expect(derived.sent[0]).toMatchObject({
      payload: { action: 'startBySelf', input: { taskId: 't2', who: 'antigravity（风主助手）' } },
    });

    const owned = bridge(() => ({ action: 'startBySelf', ok: true, error: '' }));
    const named = await ready({
      sendCommand: owned.sendCommand,
      memberId: 'antigravity',
      owner: 'Antigravity（风主助手）',
    });
    await call(named, 'task_start', { taskId: 't3' });
    expect(owned.sent[0]).toMatchObject({
      payload: { action: 'startBySelf', input: { taskId: 't3', who: 'Antigravity（风主助手）' } },
    });
  });

  it('应用没回执时直说，不编结果', async () => {
    const server = await ready({ sendCommand: () => Promise.resolve({ plugins: [], states: {} }) });
    const reply = await call(server, 'task_accept', { taskId: 't1' });
    expect(reply.result?.isError).toBe(true);
    expect(reply.result!.content[0]!.text).toContain(
      '没等到这条命令的回执：稍后重查任务中心确认结果',
    );
  });

  it('query_task 读任务中心的真状态：center 已验收、旧队列还排着队时回 accepted', async () => {
    const taskId = 't-center-accepted';
    const sendCommand = () =>
      Promise.resolve({
        plugins: [],
        states: {
          'task-board/state': {
            state: {
              center: {
                tasks: [
                  {
                    id: taskId,
                    title: '改甲',
                    status: 'accepted',
                    review: { note: '按会话结果验收：改甲' },
                  },
                ],
                events: [
                  { taskId, kind: 'submitted', text: '成员交回：改甲' },
                  { taskId, kind: 'accepted', text: '验收通过：改甲' },
                ],
              },
              tasks: [{ id: taskId, title: '改甲', status: 'queued' }],
              decisions: [],
              usageByGroup: [],
            },
          },
        },
      });
    const server = await ready({ sendCommand });
    const reply = await call(server, 'query_task', { taskId });
    expect(reply.result?.isError).toBe(false);
    const value = JSON.parse(reply.result!.content[0]!.text) as Rpc;
    expect(value).toMatchObject({
      task: { id: taskId, status: 'accepted' },
      status: 'accepted',
      result: '按会话结果验收：改甲',
      events: expect.arrayContaining(['成员交回：改甲', '验收通过：改甲']) as unknown,
    });
  });

  it('query_task 只在旧队列里的任务照旧能查到', async () => {
    const taskId = 't-legacy-only';
    const sendCommand = () =>
      Promise.resolve({
        plugins: [],
        states: {
          'task-board/state': {
            state: {
              tasks: [{ id: taskId, title: '旧队列里的活', status: 'queued' }],
              decisions: [],
              usageByGroup: [],
            },
          },
        },
      });
    const server = await ready({ sendCommand });
    const reply = await call(server, 'query_task', { taskId });
    expect(reply.result?.isError).toBe(false);
    const value = JSON.parse(reply.result!.content[0]!.text) as Rpc;
    expect(value).toEqual({
      task: { id: taskId, title: '旧队列里的活', status: 'queued' },
      decisions: [],
    });
  });
});

describe('已结束的件用 lookup 补取', () => {
  const active: Rpc[] = [
    { id: 't1', title: '甲', status: 'open', claim: null, writeScope: [], attempt: 0 },
  ];
  const finished: Rpc[] = [
    {
      id: 't9',
      title: '乙',
      status: 'accepted',
      review: { note: '按会话结果验收：乙' },
      finishedAt: 1_700_000_000_000,
      claim: null,
      writeScope: [],
      attempt: 0,
    },
  ];

  /** 在线的广播只带未结束的件（另带 finishedTotal）：已结束的件得靠 lookup 取回来。 */
  function pagedBridge(activeTasks: Rpc[], finishedTasks: Rpc[]) {
    const sent: Rpc[] = [];
    const sendCommand = (command: Rpc) => {
      sent.push(command);
      const payload = (command['payload'] ?? {}) as Rpc;
      const requestId = typeof payload['requestId'] === 'string' ? payload['requestId'] : '';
      const action = typeof payload['action'] === 'string' ? payload['action'] : '';
      const input = (payload['input'] ?? {}) as Rpc;
      const wanted = Array.isArray(input['taskIds']) ? (input['taskIds'] as string[]) : null;
      const isLookup = action === 'lookup';
      const pool = isLookup ? [...activeTasks, ...finishedTasks] : activeTasks;
      const tasks = pool.filter((task) => wanted === null || wanted.includes(String(task['id'])));
      return Promise.resolve({
        plugins: [],
        states: {
          'task-board/state': {
            state: {
              center: {
                tasks: activeTasks,
                finishedTotal: finishedTasks.length,
                lastResult: {
                  requestId,
                  action,
                  ok: true,
                  error: '',
                  ...(isLookup ? { tasks } : {}),
                },
              },
            },
          },
        },
      });
    };
    return { sent, sendCommand };
  }

  /** 假时钟：等待用例只测判断，真等轮询在测试里不现实。 */
  function fakeClock() {
    let now = Date.parse('2025-01-01T00:00:00Z');
    return {
      now: () => now,
      sleep: (ms: number) => {
        now += ms;
        return Promise.resolve();
      },
    };
  }

  it('query_task 查得到已结束的件：广播里没有就按编号 lookup 取回来', async () => {
    const fake = pagedBridge(active, finished);
    const server = await ready({ sendCommand: fake.sendCommand });
    const reply = await call(server, 'query_task', { taskId: 't9' });
    expect(reply.result?.isError).toBe(false);
    const value = JSON.parse(reply.result!.content[0]!.text) as Rpc;
    expect(value).toMatchObject({
      task: { id: 't9', status: 'accepted' },
      status: 'accepted',
      result: '按会话结果验收：乙',
    });
    // 只补取这一件，不把整张板拖回来。
    const lookup = fake.sent.find((command) => (command['payload'] as Rpc)['action'] === 'lookup');
    expect(lookup).toBeDefined();
    expect((lookup!['payload'] as Rpc)['input']).toMatchObject({ taskIds: ['t9'] });
  });

  it('task_list 不带状态列得全：已结束的件也在；按已结束状态筛也看得见', async () => {
    const fake = pagedBridge(active, finished);
    const server = await ready({ sendCommand: fake.sendCommand });
    const read = async (args: Rpc = {}) =>
      JSON.parse((await call(server, 'task_list', args)).result!.content[0]!.text) as {
        tasks: { id: string }[];
      };
    expect((await read()).tasks.map((task) => task.id)).toEqual(['t1', 't9']);
    expect((await read({ status: 'accepted' })).tasks.map((task) => task.id)).toEqual(['t9']);
    // 只看未结束的件本来就在广播里，不用再补取。
    const before = fake.sent.length;
    expect((await read({ status: 'open' })).tasks.map((task) => task.id)).toEqual(['t1']);
    expect(fake.sent.length).toBe(before + 1);
  });

  it('已结束的件按结束时刻新的在前：新作废的件就在第一页，不用翻到末页', async () => {
    const doing: Rpc[] = [
      { id: 't1', title: '甲', status: 'open', claim: null, writeScope: [], attempt: 0 },
    ];
    // 板上的先后按发布顺序：新作废的这件排最后，结束时刻却最新；t8 没记结束时刻，看更新时间。
    const ended: Rpc[] = [
      {
        id: 't7',
        title: '丙',
        status: 'cancelled',
        finishedAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000,
        claim: null,
        writeScope: [],
        attempt: 0,
      },
      {
        id: 't8',
        title: '丁',
        status: 'accepted',
        finishedAt: null,
        updatedAt: 1_700_000_100_000,
        claim: null,
        writeScope: [],
        attempt: 0,
      },
      {
        id: 't9',
        title: '戊',
        status: 'cancelled',
        finishedAt: 1_700_000_900_000,
        updatedAt: 1_700_000_900_000,
        claim: null,
        writeScope: [],
        attempt: 0,
      },
    ];
    const fake = pagedBridge(doing, ended);
    const server = await ready({ sendCommand: fake.sendCommand });
    const read = async (args: Rpc = {}) =>
      JSON.parse((await call(server, 'task_list', args)).result!.content[0]!.text) as {
        tasks: { id: string }[];
        total: number;
        nextCursor?: string;
      };
    const first = await read({ status: 'cancelled', limit: 1 });
    expect(first.tasks.map((task) => task.id)).toEqual(['t9']);
    expect(first.total).toBe(2);
    expect(first.nextCursor).toBe('1');
    expect(
      (await read({ status: 'cancelled', limit: 1, cursor: first.nextCursor })).tasks.map(
        (task) => task.id,
      ),
    ).toEqual(['t7']);
    // 整张板：未结束的件在前，已结束的件按结束时刻新的在前。
    expect((await read()).tasks.map((task) => task.id)).toEqual(['t1', 't9', 't8', 't7']);
  });

  it('取不到全量时按已结束状态查报错，不把只有未结束件的快照当成 0 条', async () => {
    const activeTasks: Rpc[] = [
      { id: 't1', title: '甲', status: 'open', claim: null, writeScope: [], attempt: 0 },
    ];
    // 补取全量丢了回执：手上只有广播里的未结束件，已结束的件一条也拿不到。
    const lostBridge = {
      sendCommand: (command: Rpc) => {
        const payload = (command['payload'] ?? {}) as Rpc;
        if (payload['action'] !== 'lookup')
          return pagedBridge(activeTasks, []).sendCommand(command);
        return Promise.resolve({
          plugins: [],
          states: {
            'task-board/state': {
              state: { center: { tasks: activeTasks, finishedTotal: 3, lastResult: null } },
            },
          },
        });
      },
    };
    const server = await ready({ sendCommand: lostBridge.sendCommand });
    const reply = await call(server, 'task_list', { status: 'cancelled' });
    expect(reply.result?.isError).toBe(true);
    expect(JSON.parse(reply.result!.content[0]!.text)).toMatchObject({
      error: '没取到已结束的件，稍后重查',
    });
    // 只看未结束的件本来就在广播里，照样列得出来。
    const open = await call(server, 'task_list', { status: 'open' });
    expect(open.result?.isError).toBe(false);
    expect(JSON.parse(open.result!.content[0]!.text)).toMatchObject({ tasks: [{ id: 't1' }] });
  });

  it('方案里的叫法也筛得到：待领、在做、已交、通过、要重排、作废', async () => {
    const doing: Rpc[] = [
      { id: 't1', title: '甲', status: 'open', claim: null, writeScope: [], attempt: 0 },
      { id: 't2', title: '乙', status: 'claimed', claim: null, writeScope: [], attempt: 0 },
      { id: 't3', title: '丙', status: 'submitted', claim: null, writeScope: [], attempt: 0 },
      { id: 't4', title: '丁', status: 'replan', claim: null, writeScope: [], attempt: 0 },
    ];
    const ended: Rpc[] = [
      { id: 't5', title: '戊', status: 'accepted', claim: null, writeScope: [], attempt: 0 },
      { id: 't6', title: '己', status: 'cancelled', claim: null, writeScope: [], attempt: 0 },
    ];
    const fake = pagedBridge(doing, ended);
    const server = await ready({ sendCommand: fake.sendCommand });
    const read = async (status: string) =>
      JSON.parse((await call(server, 'task_list', { status })).result!.content[0]!.text) as {
        tasks: { id: string }[];
      };
    // 六个方案叫法各筛一次，界面上的叫法照旧认。
    const cases: [string, string][] = [
      ['待领', 't1'],
      ['在做', 't2'],
      ['已交', 't3'],
      ['通过', 't5'],
      ['要重排', 't4'],
      ['作废', 't6'],
    ];
    for (const [alias, id] of cases) {
      expect((await read(alias)).tasks.map((task) => task.id)).toEqual([id]);
    }
    expect((await read('排队中')).tasks.map((task) => task.id)).toEqual(['t1']);
  });

  it('等待能等到已结束的件：广播里没有，lookup 取回来看见它已交回', async () => {
    const fake = pagedBridge([], finished);
    const clk = fakeClock();
    const server = await ready({ sendCommand: fake.sendCommand, now: clk.now, sleep: clk.sleep });
    const reply = await call(server, 'task_wait', { taskId: 't9', maxMinutes: 5 });
    expect(reply.result?.isError).toBe(false);
    const value = JSON.parse(reply.result!.content[0]!.text) as Rpc;
    expect(value).toMatchObject({
      taskId: 't9',
      returned: true,
      status: 'accepted',
      statusLabel: '已通过',
    });
    expect(String(value.text)).toContain('已交回');
    expect(String(value.text)).toContain('按会话结果验收：乙');
  });
});

describe('搜索笔记、读原文', () => {
  it('工具定义列出目录、标题、标签筛选，合格条件原样换成知识库命令', async () => {
    const asked: Rpc[] = [];
    const knowledge = (command: Rpc) => {
      asked.push(command);
      return Promise.resolve({ passages: [] });
    };
    const server = await ready({ knowledge });
    const listedTools = (await server.handleMessage({
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/list',
    })) as { result: { tools: { name: string; inputSchema: { properties: Rpc } }[] } };
    const tool = listedTools.result.tools.find((item) => item.name === 'knowledge_search');
    expect(Object.keys(tool!.inputSchema.properties)).toEqual(
      expect.arrayContaining(['question', 'limit', 'dir', 'heading', 'tags']),
    );
    expect(tool!.inputSchema.properties['tags']).toMatchObject({ type: 'array', maxItems: 20 });
    const reply = await call(server, 'knowledge_search', {
      question: ' 额度 ',
      dir: ' 项目/规则 ',
      heading: ' 审批 ',
      tags: ['财务', '旧规', '财务'],
    });
    expect(reply.result?.isError).toBe(false);
    expect(asked).toEqual([
      {
        type: 'knowledge',
        op: 'search',
        question: '额度',
        dir: '项目/规则',
        heading: '审批',
        tags: ['财务', '旧规'],
      },
    ]);
  });

  it('越界目录、非文字或过长的筛选条件被拒，不发命令', async () => {
    const asked: Rpc[] = [];
    const server = await ready({
      knowledge: (command: Rpc) => {
        asked.push(command);
        return Promise.resolve({});
      },
    });
    const badArgs = [
      { question: '额度', dir: '../越界' },
      { question: '额度', dir: 'C:/Windows' },
      { question: '额度', dir: '/etc' },
      { question: '额度', dir: '项目/'.repeat(100) },
      { question: '额度', dir: 42 },
      { question: '额度', heading: { text: '审批' } },
      { question: '额度', tags: '财务' },
      { question: '额度', tags: ['财务', '..'] },
      { question: '额度', tags: ['财务'.repeat(100)] },
    ];
    for (const args of badArgs) {
      const reply = await call(server, 'knowledge_search', args);
      expect(reply.result?.isError).toBe(true);
      expect(reply.result!.content[0]!.text).toMatch(/筛选|标签/);
    }
    expect(asked).toEqual([]);
  });

  it('主助手和辅助蜂群都看得到；参数原样换成发给外壳的知识库命令', async () => {
    const asked: unknown[] = [];
    const knowledge = (command: Rpc) => {
      asked.push(command);
      return Promise.resolve({ passages: [] });
    };
    const executor = await ready({
      sendCommand: () => Promise.resolve({}),
      role: 'executor',
      knowledge,
    });
    expect(await listed(executor)).toEqual(
      expect.arrayContaining(['knowledge_search', 'knowledge_read']),
    );
    expect(
      (await call(executor, 'knowledge_search', { question: ' 按钮 ', limit: 30 })).result?.isError,
    ).toBe(false);
    await call(executor, 'knowledge_read', { file: '记忆/界面.md', startLine: 5, endLine: 0 });
    expect(asked).toEqual([
      { type: 'knowledge', op: 'search', question: '按钮', limit: 10 },
      { type: 'knowledge', op: 'read', file: '记忆/界面.md', startLine: 5 },
    ]);
    const scheduler = await ready({ sendCommand: () => Promise.resolve({}), knowledge });
    expect(await listed(scheduler)).toEqual(
      expect.arrayContaining(['knowledge_search', 'knowledge_read']),
    );
  });

  it('没给问题、没给文件、连不上外壳，都回人话原因，不发命令', async () => {
    const asked: unknown[] = [];
    const server = await ready({
      sendCommand: () => Promise.resolve({}),
      knowledge: (command: Rpc) => {
        asked.push(command);
        return Promise.resolve({});
      },
    });
    const noQuestion = await call(server, 'knowledge_search', { question: '' });
    expect(noQuestion.result?.isError).toBe(true);
    expect(noQuestion.result!.content[0]!.text).toContain('要给 question');
    const noFile = await call(server, 'knowledge_read', {});
    expect(noFile.result!.content[0]!.text).toContain('要给 file');
    expect(asked).toEqual([]);

    const offline = await ready({ sendCommand: () => Promise.resolve({}) });
    const reply = await call(offline, 'knowledge_search', { question: '按钮' });
    expect(reply.result?.isError).toBe(true);
    expect(reply.result!.content[0]!.text).toContain('查不了知识库');
  });

  it('外壳答不了（比如没选资料文件夹）就把原因照实交回', async () => {
    const server = await ready({
      sendCommand: () => Promise.resolve({}),
      knowledge: () => Promise.reject(new Error('用户还没在风的设置里选资料文件夹，查不了笔记')),
    });
    const reply = await call(server, 'knowledge_search', { question: '按钮' });
    expect(reply.result?.isError).toBe(true);
    expect(reply.result!.content[0]!.text).toContain('还没在风的设置里选资料文件夹');
  });
});

/** 没有后台时 MCP 自己拉起基座：令牌对了能连上管道、发出查看清单的命令并拿到回包。 */
describe('自己拉起基座的任务中心管道', () => {
  it('临时数据目录里自己拉起基座后连管道发 list 有回包，测完停掉', async () => {
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const nodePath = await import('node:path');
    const contracts = await import('@feng/contracts');
    const baseBoot = await import('./base-standalone-boot');
    const { connectPipeBridge } = (await import(
      new URL('../../plugins/dispatch/mcp/server.mjs', import.meta.url).href
    )) as unknown as {
      connectPipeBridge: (
        path: string,
        onclose: null,
        token: string,
      ) => Promise<{
        close: () => Promise<void>;
        send: (command: Record<string, unknown>) => Promise<unknown>;
      }>;
    };

    const tmp = mkdtempSync(nodePath.join(tmpdir(), 'feng-mcp-autostart-'));
    const bootDir = baseBoot.createBaseBootDir();
    const pipePath = contracts.taskMcpPipeName('mcp-autostart-' + Date.now() + '-' + Math.random());
    let spawned: BaseProcess | null = null;
    // 这条单测就是要「自己拉起基座」：外层环境里的「不许自起」开关（开发态常用）这一趟不认它。
    const autostartEnv: Record<string, string | undefined> = {
      ...process.env,
      FENG_MCP_PIPE: pipePath,
    };
    delete autostartEnv['FENG_NO_AUTOSTART'];
    try {
      const access = await contracts.ensureBasePipeAddress({
        dataRoot: nodePath.join(tmp, '数据'),
        env: autostartEnv,
        timeoutMs: 15_000,
        launch: ({ dataRoot, env }) => {
          spawned = baseBoot.spawnStandaloneBase({
            bootDir,
            tmp,
            dataDir: dataRoot,
            env: { FENG_MCP_PIPE: env['FENG_MCP_PIPE'] ?? pipePath },
          });
          return spawned.child;
        },
      });
      expect(access).not.toBeNull();
      expect(access!.started).toBe(true);
      const bridge = await connectPipeBridge(pipePath, null, access!.address.token);
      try {
        const result = await bridge.send({
          type: 'plugin:event',
          pluginId: 'task-board',
          event: 'task-board/command',
          payload: { op: 'state' },
        });
        expect(result).toMatchObject({ states: { 'task-board/state': { state: { center: {} } } } });
      } finally {
        await bridge.close();
      }
    } finally {
      if (spawned !== null) await baseBoot.stopBase(spawned);
      rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      rmSync(bootDir, { recursive: true, force: true });
    }
  }, 120_000);
});

describe('task_wait 等交回', () => {
  /** 假时钟：sleep 前进时间、now 读它，等多久由测试说了算，真等 15 秒的轮询在测试里不现实。 */
  function clock(start = Date.parse('2025-01-01T00:00:00Z')) {
    let now = start;
    return {
      now: () => now,
      sleep: (ms: number) => {
        now += ms;
        return Promise.resolve();
      },
    };
  }

  function boardState(task: Rpc | null) {
    return {
      plugins: [],
      states: {
        'task-board/state': {
          state: { center: { tasks: task === null ? [] : [task] } },
        },
      },
    };
  }

  async function waitCall(
    sendCommand: (command: Rpc) => Promise<Rpc>,
    clk: ReturnType<typeof clock>,
    args: Rpc = {},
  ) {
    const server = await ready({ sendCommand, now: clk.now, sleep: clk.sleep });
    return call(server, 'task_wait', args);
  }

  it('成员那边多了一条失败（还没到最终态）：当场回来，带上新的原因', async () => {
    const taskId = 't-wait-member-failed';
    const start = Date.parse('2025-01-01T00:00:00Z');
    const clk = clock(start);
    let queries = 0;
    const failure = {
      at: start + 1,
      memberId: 'marvis',
      model: '',
      kind: 'cannot_start',
      message: 'Marvis 已拉起，但调试端口 9222 一直没有通',
      final: false,
    };
    const reply = await waitCall(
      () => {
        queries += 1;
        return Promise.resolve(
          boardState({
            id: taskId,
            title: '导出资料',
            status: 'claimed',
            // 租期放到一小时后：sweep 不把这件当坏数据判失联。
            claim: {
              memberId: 'marvis',
              sessionId: 's-wait-failed',
              leaseUntil: start + 60 * 60_000,
              bySelf: false,
            },
            failures: queries >= 2 ? [failure] : [],
            updatedAt: clk.now(),
          }),
        );
      },
      clk,
      { taskId, maxMinutes: 30 },
    );
    expect(queries).toBe(2);
    const value = JSON.parse(reply.result!.content[0]!.text) as Rpc;
    expect(value).toMatchObject({
      taskId,
      returned: false,
      memberFailed: true,
      status: 'claimed',
      failures: [{ memberId: 'marvis', kind: 'cannot_start', final: false }],
    });
    expect(String(value.text)).toContain('派活出错');
    expect(String(value.text)).toContain('Marvis 已拉起，但调试端口 9222 一直没有通');
    expect(String(value.text)).toContain('已换人重派');
  });

  it('开始等的时候已有的失败不算新失败：照旧等交回', async () => {
    const taskId = 't-wait-old-failure';
    const start = Date.parse('2025-01-01T00:00:00Z');
    const clk = clock(start);
    let queries = 0;
    const old = {
      at: start - 1_000,
      memberId: 'marvis',
      model: '',
      kind: 'crashed',
      message: '上回会话崩了',
      final: false,
    };
    const reply = await waitCall(
      () => {
        queries += 1;
        return Promise.resolve(
          boardState({
            id: taskId,
            title: '导出资料',
            status: queries >= 2 ? 'submitted' : 'claimed',
            claim: {
              memberId: 'feng',
              sessionId: 's-old-failure',
              leaseUntil: start + 60 * 60_000,
              bySelf: false,
            },
            failures: [old],
            review: { note: '做完了' },
            updatedAt: clk.now(),
          }),
        );
      },
      clk,
      { taskId, maxMinutes: 30 },
    );
    const value = JSON.parse(reply.result!.content[0]!.text) as Rpc;
    expect(value).toMatchObject({ taskId, returned: true, status: 'submitted' });
    expect(value['memberFailed']).toBeUndefined();
  });

  it('主助手看得到 task_wait，说明里写了不用另起等待命令', async () => {
    const server = await ready({ sendCommand: () => Promise.resolve({}) });
    const result = (await server.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
    })) as { result: { tools: { name: string; description: string }[] } };
    const tool = result.result.tools.find((item) => item.name === 'task_wait');
    expect(tool).toBeDefined();
    expect(tool!.description).toContain('不用另起等待命令');
    expect(tool!.description).toContain('疑似卡死');
    expect(tool!.description).toContain('没进展');
    expect(
      await listed(await ready({ sendCommand: () => Promise.resolve({}), role: 'executor' })),
    ).not.toContain('task_wait');
  });

  it('交回即返回：第一拍就交回了，不空等', async () => {
    const taskId = 't-wait-done';
    const sent: Rpc[] = [];
    const clk = clock();
    const reply = await waitCall(
      (command) => {
        sent.push(command);
        return Promise.resolve(
          boardState({
            id: taskId,
            title: '改甲',
            status: 'submitted',
            review: { note: '成员交回正文：改好了' },
            updatedAt: clk.now(),
          }),
        );
      },
      clk,
      { taskId },
    );
    expect(sent.length).toBe(1);
    const value = JSON.parse(reply.result!.content[0]!.text) as Rpc;
    expect(value).toMatchObject({
      taskId,
      returned: true,
      status: 'submitted',
      statusLabel: '待验收',
    });
    expect(String(value.text)).toContain('已交回');
    expect(String(value.text)).toContain('成员交回正文：改好了');
    expect(reply.result?.isError).toBe(false);
  });

  it('超过 maxMinutes 返回当前状态和最近一次动静', async () => {
    const taskId = 't-wait-timeout';
    const clk = clock();
    const reply = await waitCall(
      () =>
        Promise.resolve(
          boardState({
            id: taskId,
            title: '还在做',
            status: 'claimed',
            // 真实的进行中一定有领取记录；租期放到一小时后，sweep 不把它当坏数据回收。
            claim: {
              memberId: 'feng',
              sessionId: 's1',
              leaseUntil: clk.now() + 60 * 60_000,
              bySelf: false,
            },
            updatedAt: clk.now(), // 动静一直很新，只测超时
          }),
        ),
      clk,
      { taskId, maxMinutes: 20, quietMinutes: 30 },
    );
    const value = JSON.parse(reply.result!.content[0]!.text) as Rpc;
    expect(value).toMatchObject({
      taskId,
      returned: false,
      status: 'claimed',
      statusLabel: '进行中',
      waitedMinutes: 20,
    });
    expect(typeof value.lastActivityAt).toBe('string');
    expect(String(value.text)).toContain('还没交回');
    expect(reply.result?.isError).toBe(false);
  });

  it('15 分钟没动静提前回来报可能卡住', async () => {
    const taskId = 't-wait-quiet';
    const clk = clock();
    const start = clk.now();
    const reply = await waitCall(
      () =>
        Promise.resolve(
          boardState({
            id: taskId,
            title: '没了动静',
            status: 'claimed',
            // 真实的进行中一定有领取记录；租期放到一小时后，sweep 不把它当坏数据回收。
            claim: {
              memberId: 'feng',
              sessionId: 's1',
              leaseUntil: start + 60 * 60_000,
              bySelf: false,
            },
            updatedAt: start, // 查的时候时间在往前走，进展停在原地
          }),
        ),
      clk,
      { taskId }, // 默认 quietMinutes 15
    );
    const value = JSON.parse(reply.result!.content[0]!.text) as Rpc;
    expect(value).toMatchObject({
      taskId,
      returned: false,
      status: 'claimed',
      waitedMinutes: 15,
    });
    expect(String(value.text)).toContain('可能卡住');
    expect(reply.result?.isError).toBe(false);
  });

  it('编号不存在直接报错，不空等', async () => {
    const reply = await waitCall(() => Promise.resolve(boardState(null)), clock(), {
      taskId: 't-missing',
      maxMinutes: 20,
    });
    expect(reply.result?.isError).toBe(true);
    expect(reply.result!.content[0]!.text).toContain(
      '任务中心没有 t-missing：核对编号，或先用 task_list 看现在有哪些任务',
    );
  });

  it('等的任务被 sweep 报看门狗预警时当场返回预警现场', async () => {
    const taskId = 't-wait-lost';
    const clk = clock();
    const start = clk.now();
    const progressAt = start - 30 * 60_000;
    const task: Rpc = {
      id: taskId,
      title: '等交回时没续租',
      status: 'claimed',
      claim: { memberId: 'feng', sessionId: 's1', leaseUntil: start - 1, bySelf: false },
      progress: { at: progressAt, by: 'feng', text: '做到一半' },
      updatedAt: progressAt,
    };
    const reply = await waitCall(() => Promise.resolve(boardState(task)), clk, { taskId });
    const value = JSON.parse(reply.result!.content[0]!.text) as Rpc;
    expect(value).toMatchObject({ taskId, returned: false, status: 'claimed' });
    // sweep 只报预警不改状态：租约超时当场唤醒，返回里带齐预警现场。
    expect(Number(value['waitedMinutes'])).toBeLessThan(5);
    const watchAlert = (value as unknown as { watchAlert?: Rpc }).watchAlert ?? {};
    expect(watchAlert).toMatchObject({
      taskId,
      kind: 'lease_expired',
      reason: 'lease_expired',
      detail: 'feng 30 分钟没动静，请上级定夺',
      stuckReason: 'lease_expired',
    });
    expect(value.lastProgressAt).toBe(new Date(progressAt).toISOString());
    expect(String(value.text)).toContain('预警：任务 t-wait-lost');
    expect(String(value.text)).toContain('feng 30 分钟没动静');
    expect(reply.result?.isError).toBe(false);
  });

  it('被报卡住时返回遇到的问题和卡住原因', async () => {
    const taskId = 't-wait-stuck';
    const clk = clock();
    const start = clk.now();
    const progressAt = start - 60_000;
    const reply = await waitCall(
      () =>
        Promise.resolve(
          boardState({
            id: taskId,
            title: '做不下去',
            status: 'stuck',
            stuckReason: '缺接口文档',
            progress: { at: progressAt, by: 'feng', text: '卡在文档' },
            updatedAt: start,
          }),
        ),
      clk,
      { taskId },
    );
    const value = JSON.parse(reply.result!.content[0]!.text) as Rpc;
    expect(value).toMatchObject({
      taskId,
      returned: false,
      status: 'stuck',
      statusLabel: '卡住',
      reason: '缺接口文档',
    });
    expect(value.lastProgressAt).toBe(new Date(progressAt).toISOString());
    expect(String(value.text)).toContain('卡住');
    expect(String(value.text)).toContain('缺接口文档');
    expect(reply.result?.isError).toBe(false);
  });

  it('进程退出标失联时说明退出原因、正在做什么和做了多久', async () => {
    const taskId = 't-wait-exit';
    const clk = clock();
    const start = clk.now();
    const doingSince = start - 2 * 60_000;
    let calls = 0;
    const board = () => {
      calls += 1;
      const exited = calls > 1;
      return {
        plugins: [],
        states: {
          'task-board/state': {
            state: {
              center: {
                tasks: [
                  {
                    id: taskId,
                    title: '进程退了',
                    status: exited ? 'lost' : 'claimed',
                    ...(exited
                      ? {}
                      : {
                          claim: {
                            memberId: 'feng',
                            doing: '跑测试',
                            doingSince,
                            leaseUntil: start + 30 * 60_000,
                            bySelf: false,
                          },
                        }),
                    progress: { at: start, by: 'feng', text: '做到一半' },
                    updatedAt: start,
                  },
                ],
                events: exited
                  ? [
                      {
                        taskId,
                        actor: '派活',
                        kind: 'process_exited',
                        text: '会话进程退出：窗口被关',
                        at: start,
                      },
                    ]
                  : [],
              },
            },
          },
        },
      };
    };
    const reply = await waitCall(() => Promise.resolve(board()), clk, { taskId });
    const value = JSON.parse(reply.result!.content[0]!.text) as Rpc;
    expect(value).toMatchObject({
      status: 'lost',
      reason: '会话进程退出：窗口被关',
      eventKind: 'process_exited',
      eventLabel: '进程退了',
      eventText: '会话进程退出：窗口被关',
      doing: '跑测试',
      doingMs: 2 * 60_000 + 15_000, // 第二拍认到事件，多算了一次 15 秒轮询间隔
    });
    expect(String(value.text)).toContain('进程退了');
    expect(String(value.text)).toContain('跑测试');
    expect(String(value.text)).toContain('2 分钟');
  });

  it('报疑似卡死时带回事件原文、正在做什么和做了多久', async () => {
    const taskId = 't-wait-hung';
    const clk = clock();
    const start = clk.now();
    const doingSince = start - 3 * 60_000;
    const reply = await waitCall(
      () =>
        Promise.resolve({
          plugins: [],
          states: {
            'task-board/state': {
              state: {
                center: {
                  tasks: [
                    {
                      id: taskId,
                      title: '等接口',
                      status: 'claimed',
                      claim: {
                        memberId: 'feng',
                        doing: '等接口文档',
                        doingSince,
                        doingTimeoutMs: 10 * 60_000,
                        leaseUntil: start + 30 * 60_000,
                        bySelf: false,
                      },
                      updatedAt: start,
                    },
                  ],
                  events: [
                    {
                      taskId,
                      actor: 'system',
                      kind: 'hung',
                      text: '90 秒没报平安，疑似卡死',
                      at: start,
                    },
                  ],
                },
              },
            },
          },
        }),
      clk,
      { taskId },
    );
    const value = JSON.parse(reply.result!.content[0]!.text) as Rpc;
    expect(value).toMatchObject({
      status: 'claimed',
      returned: false,
      eventKind: 'hung',
      eventLabel: '疑似卡死',
      eventText: '90 秒没报平安，疑似卡死',
      doing: '等接口文档',
      doingMs: 3 * 60_000,
    });
    expect(String(value.text)).toContain('疑似卡死');
    expect(String(value.text)).toContain('等接口文档');
    expect(String(value.text)).toContain('3 分钟');
    expect(reply.result?.isError).toBe(false);
  });

  it('没进展当场返回；同一条事件再等不会立刻又回来', async () => {
    const taskId = 't-wait-no-progress';
    const clk = clock();
    const start = clk.now();
    const doingSince = start - 10 * 60_000;
    let calls = 0;
    const sendCommand = () => {
      calls += 1;
      return Promise.resolve({
        plugins: [],
        states: {
          'task-board/state': {
            state: {
              center: {
                tasks: [
                  {
                    id: taskId,
                    title: '改甲',
                    status: 'claimed',
                    claim: {
                      memberId: 'feng',
                      doing: '改甲',
                      doingSince,
                      doingTimeoutMs: 10 * 60_000,
                      leaseUntil: start + 60 * 60_000,
                      bySelf: false,
                    },
                    updatedAt: clk.now(),
                  },
                ],
                events: [
                  {
                    taskId,
                    actor: 'system',
                    kind: 'no_progress',
                    text: '10 分钟没有进展：正在 改甲',
                    at: start,
                  },
                ],
              },
            },
          },
        },
      });
    };
    const server = await ready({ sendCommand, now: clk.now, sleep: clk.sleep });
    const first = await call(server, 'task_wait', { taskId });
    const value = JSON.parse(first.result!.content[0]!.text) as Rpc;
    expect(value).toMatchObject({
      status: 'claimed',
      returned: false,
      eventKind: 'no_progress',
      eventLabel: '没有进展',
      eventText: '10 分钟没有进展：正在 改甲',
      doing: '改甲',
      doingMs: 10 * 60_000,
    });
    expect(String(value.text)).toContain('没有进展');
    expect(String(value.text)).toContain('10 分钟');

    const second = await call(server, 'task_wait', { taskId, maxMinutes: 1, quietMinutes: 120 });
    const again = JSON.parse(second.result!.content[0]!.text) as Rpc;
    expect(again).toMatchObject({ status: 'claimed', returned: false });
    expect(again).not.toHaveProperty('eventKind');
    expect(String(again.text)).toContain('还没交回');
    expect(calls).toBeGreaterThan(1);
  });

  it('交回照旧：状态和交回正文不变', async () => {
    const taskId = 't-wait-done-again';
    const clk = clock();
    const reply = await waitCall(
      () =>
        Promise.resolve(
          boardState({
            id: taskId,
            title: '改甲',
            status: 'submitted',
            review: { note: '成员交回正文：改好了' },
            updatedAt: clk.now(),
          }),
        ),
      clk,
      { taskId },
    );
    const value = JSON.parse(reply.result!.content[0]!.text) as Rpc;
    expect(value).toMatchObject({
      taskId,
      returned: true,
      status: 'submitted',
      statusLabel: '待验收',
    });
    expect(value).not.toHaveProperty('reason');
    expect(String(value.text)).toContain('已交回');
    expect(String(value.text)).toContain('成员交回正文：改好了');
    expect(reply.result?.isError).toBe(false);
  });
});

describe('任务中心请求编号：每次随机、回执各存各的', () => {
  /** 编号形如 mcp-center-<UUID>：随机那截是标准 UUID，不再按进程号和序号拼。 */
  const UUID = /^mcp-center-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

  function requestIdsOf(sent: Rpc[]): string[] {
    return sent.map((command) => {
      const payload = (command['payload'] ?? {}) as Rpc;
      return typeof payload['requestId'] === 'string' ? payload['requestId'] : '';
    });
  }

  it('发出去的请求编号是 UUID，两条命令各不相同', async () => {
    const fake = bridge(() => ({ ok: true, error: '' }));
    const server = await ready({ sendCommand: fake.sendCommand });
    await call(server, 'task_accept', { taskId: 't-uuid-a' });
    await call(server, 'task_accept', { taskId: 't-uuid-b' });
    const ids = requestIdsOf(fake.sent);
    expect(ids).toHaveLength(2);
    for (const id of ids) expect(id).toMatch(UUID);
    expect(ids[0]).not.toBe(ids[1]);
  });

  it('并发两条命令各拿各的回执：lastResult 被别的命令顶掉，多槽 results 里照样取得到自己那条', async () => {
    // 服务端按请求编号分槽留回执；lastResult 是「最后到的那条」，可能是别的命令的。
    const sendCommand = (command: Rpc) => {
      const payload = (command['payload'] ?? {}) as Rpc;
      const input = (payload['input'] ?? {}) as Rpc;
      const requestId = typeof payload['requestId'] === 'string' ? payload['requestId'] : '';
      const taskId = typeof input['taskId'] === 'string' ? input['taskId'] : '';
      const receipt = {
        requestId,
        action: typeof payload['action'] === 'string' ? payload['action'] : '',
        ok: true,
        error: '',
        task: { id: taskId, title: '并发件', status: 'claimed', version: 1 },
      };
      return Promise.resolve({
        plugins: [],
        states: {
          'task-board/state': {
            state: {
              center: {
                tasks: [],
                results: { [requestId]: receipt },
                // 别的命令刚好在这一刻回包：lastResult 不是这一次的。
                lastResult: {
                  requestId: 'mcp-other-command',
                  action: 'cancel',
                  ok: false,
                  error: '别件的回执',
                },
              },
            },
          },
        },
      });
    };
    const server = await ready({ sendCommand });
    const [a, b] = await Promise.all([
      call(server, 'task_accept', { taskId: 't-slot-a' }),
      call(server, 'task_cancel', { taskId: 't-slot-b', reason: '乙作废' }),
    ]);
    const valueA = JSON.parse(a.result!.content[0]!.text) as Rpc;
    const valueB = JSON.parse(b.result!.content[0]!.text) as Rpc;
    expect(valueA).toMatchObject({ ok: true, task: { id: 't-slot-a' } });
    expect(valueB).toMatchObject({ ok: true, task: { id: 't-slot-b' } });
    // 谁也没把「别件的回执」当成自己的，也没误报没等到回执。
    expect(valueA['error']).toBeUndefined();
    expect(valueB['error']).toBeUndefined();
    expect(a.result?.isError).toBe(false);
    expect(b.result?.isError).toBe(false);
  });
});

/** 写范围里的路径在仓库里找不到时只提醒、不挡发布：新建的文件、目录本来就不存在。 */
describe('任务中心的写范围提醒', () => {
  /** 拿一个临时目录当仓库，按给的文件建出目录和文件，测完整个删掉。 */
  const withRepo = async (files: string[], run: (repo: string) => Promise<void>) => {
    const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const nodePath = await import('node:path');
    const repo = mkdtempSync(nodePath.join(tmpdir(), 'feng-mcp-scope-'));
    try {
      for (const file of files) {
        const full = nodePath.join(repo, file);
        mkdirSync(nodePath.dirname(full), { recursive: true });
        writeFileSync(full, '// 占位\n');
      }
      await run(repo);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  };

  it('写范围里的条目在仓库里都找得到时，回执里没有缺件和提醒', async () => {
    await withRepo(['src/甲.mjs'], async (repo) => {
      const fake = bridge(() => ({
        action: 'publish',
        ok: true,
        error: '',
        task: { id: 't1', title: '甲' },
      }));
      const server = await ready({ sendCommand: fake.sendCommand });
      const reply = await call(server, 'task_publish', {
        title: '甲',
        writeScope: ['src/甲.mjs', 'src'],
        repoPath: repo,
      });
      const value = JSON.parse(reply.result!.content[0]!.text) as Rpc;
      expect(value).toMatchObject({ ok: true, task: { id: 't1' } });
      expect(value['writeScopeMissing']).toBeUndefined();
      expect(value['writeScopeHint']).toBeUndefined();
      expect(reply.result?.isError).toBe(false);
    });
  });

  it('写范围里有一条在仓库里找不到就列出来提醒，发布照样成功', async () => {
    await withRepo(['src/甲.mjs'], async (repo) => {
      const fake = bridge(() => ({
        action: 'publish',
        ok: true,
        error: '',
        task: { id: 't1', title: '甲' },
      }));
      const server = await ready({ sendCommand: fake.sendCommand });
      const reply = await call(server, 'task_publish', {
        title: '甲',
        writeScope: ['src/甲.mjs', 'tests/e2e/visual.spec.ts-snapshots'],
        repoPath: repo,
      });
      const value = JSON.parse(reply.result!.content[0]!.text) as Rpc;
      expect(value['writeScopeMissing']).toEqual(['tests/e2e/visual.spec.ts-snapshots']);
      expect(String(value['writeScopeHint'])).toContain('写范围里这几条在仓库里找不到');
      expect(String(value['writeScopeHint'])).toContain('tests/e2e/visual.spec.ts-snapshots');
      expect(value).toMatchObject({ ok: true, task: { id: 't1' } });
      expect(reply.result?.isError).toBe(false);
    });
  });

  it('改任务时改写范围同样提醒；changes 没给仓库就用那件任务的仓库', async () => {
    await withRepo(['src/甲.mjs'], async (repo) => {
      const fake = bridge(() => ({
        action: 'edit',
        ok: true,
        error: '',
        task: { id: 't1', title: '甲', repoPath: repo, version: 2 },
      }));
      const server = await ready({ sendCommand: fake.sendCommand });
      const reply = await call(server, 'task_edit', {
        taskId: 't1',
        changes: { writeScope: ['src/甲.mjs', 'src/丙'] },
        note: '写范围改到丙',
      });
      const value = JSON.parse(reply.result!.content[0]!.text) as Rpc;
      expect(value['writeScopeMissing']).toEqual(['src/丙']);
      expect(String(value['writeScopeHint'])).toContain('src/丙');
      expect(reply.result?.isError).toBe(false);
    });
  });
});

describe('task_wait 订阅管道推送', () => {
  /** 假桥：第一拍这件活在做，之后那一拍就交回。 */
  function flippingBridge() {
    let stateQueries = 0;
    const start = Date.parse('2025-01-01T00:00:00Z');
    const sendCommand = (command: Rpc) => {
      const payload = (command['payload'] ?? {}) as Rpc;
      if (payload['op'] !== 'state') return Promise.resolve({ states: {} });
      stateQueries += 1;
      const status = stateQueries >= 2 ? 'submitted' : 'claimed';
      return Promise.resolve({
        states: {
          'task-board/state': {
            state: {
              center: {
                tasks: [
                  {
                    id: 't1',
                    title: '推送的件',
                    status,
                    // 进行中的件一定有领取记录；租期放到一小时后，sweep 不把它当坏数据判失联。
                    claim: {
                      memberId: 'feng',
                      sessionId: 's1',
                      leaseUntil: start + 60 * 60_000,
                      bySelf: false,
                    },
                    review: { note: '做完了' },
                    updatedAt: start,
                  },
                ],
                events: [],
                finishedTotal: 0,
              },
            },
          },
        },
      });
    };
    return { sendCommand, queries: () => stateQueries };
  }

  it('收到推送就叫醒：不用等 15 秒那一拍，等完把订阅关掉', async () => {
    const bridge = flippingBridge();
    const closed: string[] = [];
    let wake: (() => void) | null = null;
    const server = await ready({
      sendCommand: bridge.sendCommand,
      // 时钟不往前走、sleep 永不返回：只有推送能把这趟等结束，光靠轮询会卡到测试超时。
      now: () => Date.parse('2025-01-01T00:00:00Z'),
      sleep: () => new Promise<void>(() => undefined),
      pushStream: (taskId: string) => {
        expect(taskId).toBe('t1');
        return {
          next: () =>
            new Promise<void>((resolve) => {
              wake = resolve;
              if (bridge.queries() === 1) {
                setTimeout(() => {
                  if (wake !== null) wake();
                }, 10);
              }
            }),
          close: () => {
            closed.push(taskId);
            wake = null;
          },
        };
      },
    });
    const reply = await call(server, 'task_wait', { taskId: 't1', maxMinutes: 5 });
    expect(reply.result?.isError).toBe(false);
    const value = JSON.parse(reply.result!.content[0]!.text) as Rpc;
    expect(value).toMatchObject({ taskId: 't1', returned: true, status: 'submitted' });
    expect(String(value.text)).toContain('做完了');
    // 等完把订阅关掉：管道那头不留手尾。
    expect(closed).toEqual(['t1']);
  });

  it('订阅不上（返回 null）时照旧按间隔查：行为和以前一样', async () => {
    const bridge = flippingBridge();
    let now = Date.parse('2025-01-01T00:00:00Z');
    const server = await ready({
      sendCommand: bridge.sendCommand,
      now: () => now,
      sleep: (ms: number) => {
        now += ms;
        return Promise.resolve();
      },
      pushStream: () => null,
    });
    const reply = await call(server, 'task_wait', { taskId: 't1', maxMinutes: 5 });
    const value = JSON.parse(reply.result!.content[0]!.text) as Rpc;
    expect(value).toMatchObject({ taskId: 't1', returned: true, status: 'submitted' });
    expect(bridge.queries()).toBeGreaterThanOrEqual(2);
  });
});

describe('task_events 挂着等要紧动静', () => {
  /** 假时钟：sleep 推进时间、now 读它；推送 next() 按顺序回一帧，回完回 undefined。 */
  function clock(start = Date.parse('2025-01-01T00:00:00Z')) {
    let now = start;
    return {
      now: () => now,
      sleep: (ms: number) => {
        now += ms;
        return Promise.resolve();
      },
    };
  }

  function boardOf(tasks: Rpc[]) {
    return {
      states: {
        'task-board/state': { state: { center: { tasks, events: [] } } },
      },
    };
  }

  it('推来一条交回就返回：挂着等到任务交回', async () => {
    const start = Date.parse('2025-01-01T00:00:00Z');
    const clk = clock(start);
    let queries = 0;
    const frames = [{ push: 'task_changed', payload: { taskId: 't1' } }];
    let index = 0;
    const server = await ready({
      sendCommand: (command: Rpc) => {
        const payload = (command['payload'] ?? {}) as Rpc;
        if (payload['op'] !== 'state') return Promise.resolve({ states: {} });
        queries += 1;
        const status = queries >= 2 ? 'submitted' : 'claimed';
        return Promise.resolve(
          boardOf([
            { id: 't1', title: '导出资料', status, review: { note: '做完了' }, updatedAt: start },
          ]),
        );
      },
      now: clk.now,
      sleep: clk.sleep,
      pushStream: () => ({
        next: () => Promise.resolve(frames[index++]),
        close: () => undefined,
      }),
    });
    const reply = await call(server, 'task_events', { timeoutSeconds: 300 });
    const value = JSON.parse(reply.result!.content[0]!.text) as Rpc;
    expect(value['events']).toHaveLength(1);
    expect((value['events'] as Rpc[])[0]).toMatchObject({
      taskId: 't1',
      title: '导出资料',
      kind: '交回',
      text: '做完了',
    });
  });

  it('卡住的事件正文先写卡住原因：额度用完的原始报错主助手一眼看到', async () => {
    const start = Date.parse('2025-01-01T00:00:00Z');
    const clk = clock(start);
    let queries = 0;
    const frames = [{ push: 'task_changed', payload: { taskId: 't3' } }];
    let index = 0;
    const server = await ready({
      sendCommand: (command: Rpc) => {
        const payload = (command['payload'] ?? {}) as Rpc;
        if (payload['op'] !== 'state') return Promise.resolve({ states: {} });
        queries += 1;
        const status = queries >= 2 ? 'stuck' : 'claimed';
        return Promise.resolve(
          boardOf([
            {
              id: 't3',
              title: '改配置',
              status,
              stuckReason: '模型额度用完：429 RESOURCE_EXHAUSTED',
              updatedAt: start,
            },
          ]),
        );
      },
      now: clk.now,
      sleep: clk.sleep,
      pushStream: () => ({
        next: () => Promise.resolve(frames[index++]),
        close: () => undefined,
      }),
    });
    const reply = await call(server, 'task_events', { timeoutSeconds: 300 });
    const value = JSON.parse(reply.result!.content[0]!.text) as Rpc;
    expect((value['events'] as Rpc[])[0]).toMatchObject({
      taskId: 't3',
      kind: '卡住',
      text: '模型额度用完：429 RESOURCE_EXHAUSTED',
    });
  });

  it('推来 member_failed 就返回：派活通知换人', async () => {
    const start = Date.parse('2025-01-01T00:00:00Z');
    const clk = clock(start);
    const frames = [
      {
        push: 'dispatch_notice',
        payload: {
          kind: 'member_failed',
          status: 'error',
          message: '「导出资料」Marvis 起不来，已放回队里换人重派',
          taskId: 't2',
          at: start + 1_000,
        },
      },
    ];
    let index = 0;
    const server = await ready({
      sendCommand: () => Promise.resolve({ states: {} }),
      now: clk.now,
      // sleep 永不返回：只有推送帧能结束这趟等，光靠兜底节拍拿不到帧内容。
      sleep: () => new Promise<void>(() => undefined),
      pushStream: () => ({
        next: () => Promise.resolve(frames[index++]),
        close: () => undefined,
      }),
    });
    const reply = await call(server, 'task_events', { timeoutSeconds: 60 });
    const value = JSON.parse(reply.result!.content[0]!.text) as Rpc;
    expect(value['events']).toHaveLength(1);
    expect((value['events'] as Rpc[])[0]).toMatchObject({
      taskId: 't2',
      kind: '换人',
      text: '「导出资料」Marvis 起不来，已放回队里换人重派',
    });
  });

  it('推来 watch_alert 就返回：预警带齐任务号、类型、卡住原因、命令和尾输出', async () => {
    const start = Date.parse('2025-01-01T00:00:00Z');
    const clk = clock(start);
    const frames = [
      {
        push: 'watch_alert',
        payload: {
          taskId: 't9',
          kind: 'verify_timeout',
          reason: '验收命令超时',
          detail: '验收命令 12 分钟没跑完，未强杀进程',
          stuckReason: '验收命令跑不完',
          command: ['npx', 'pnpm', 'verify'],
          tailOutput: '最后一行输出',
          at: start + 1000,
        },
      },
    ];
    let index = 0;
    const server = await ready({
      sendCommand: () => Promise.resolve({ states: {} }),
      now: clk.now,
      // sleep 永不返回：只有预警帧能把这趟等结束。
      sleep: () => new Promise<void>(() => undefined),
      pushStream: () => ({
        next: () => Promise.resolve(frames[index++]),
        close: () => undefined,
      }),
    });
    const reply = await call(server, 'task_events', { timeoutSeconds: 60 });
    const value = JSON.parse(reply.result!.content[0]!.text) as Rpc;
    const events = value['events'] as Rpc[];
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ taskId: 't9', kind: '预警' });
    const first = events[0]!;
    expect(first['watchAlert']).toMatchObject({
      taskId: 't9',
      kind: 'verify_timeout',
      reason: '验收命令超时',
      stuckReason: '验收命令跑不完',
      command: 'npx pnpm verify',
      tailOutput: '最后一行输出',
    });
    const text = String(first.text);
    for (const part of [
      't9',
      'verify_timeout',
      '验收命令超时',
      'npx pnpm verify',
      '最后一行输出',
    ]) {
      expect(text).toContain(part);
    }
  });

  it('按 taskIds 过滤：不相关的推送不返回，等到相关的才回来', async () => {
    const start = Date.parse('2025-01-01T00:00:00Z');
    const clk = clock(start);
    let queries = 0;
    const frames = [
      { push: 'task_changed', payload: { taskId: 't2' } },
      { push: 'task_changed', payload: { taskId: 't1' } },
    ];
    let index = 0;
    const server = await ready({
      sendCommand: (command: Rpc) => {
        const payload = (command['payload'] ?? {}) as Rpc;
        if (payload['op'] !== 'state') return Promise.resolve({ states: {} });
        queries += 1;
        const t1Status = queries >= 2 ? 'submitted' : 'claimed';
        return Promise.resolve(
          boardOf([
            {
              id: 't1',
              title: '目标',
              status: t1Status,
              review: { note: '好了' },
              updatedAt: start,
            },
            {
              id: 't2',
              title: '别的',
              status: 'submitted',
              review: { note: '别的好了' },
              updatedAt: start,
            },
          ]),
        );
      },
      now: clk.now,
      sleep: clk.sleep,
      pushStream: () => ({
        next: () => Promise.resolve(frames[index++]),
        close: () => undefined,
      }),
    });
    const reply = await call(server, 'task_events', { taskIds: ['t1'], timeoutSeconds: 300 });
    const value = JSON.parse(reply.result!.content[0]!.text) as Rpc;
    expect(value['events']).toHaveLength(1);
    expect((value['events'] as Rpc[])[0]).toMatchObject({
      taskId: 't1',
      kind: '交回',
      text: '好了',
    });
  });

  it('超时返回空：没有推送就等到超时回空清单', async () => {
    const start = Date.parse('2025-01-01T00:00:00Z');
    const clk = clock(start);
    const server = await ready({
      sendCommand: () =>
        Promise.resolve(
          boardOf([{ id: 't1', title: '在做的', status: 'claimed', updatedAt: start }]),
        ),
      now: clk.now,
      sleep: clk.sleep,
      pushStream: () => ({
        next: () => new Promise<void>(() => undefined),
        close: () => undefined,
      }),
    });
    const reply = await call(server, 'task_events', { timeoutSeconds: 30 });
    const value = JSON.parse(reply.result!.content[0]!.text) as Rpc;
    expect(value['events']).toEqual([]);
  });
});
