import { describe, expect, it } from 'vitest';
import {
  createMcpServer,
  EXECUTOR_TOOL_NAMES,
  SCHEDULER_TOOL_NAMES,
} from '../../plugins/dispatch/mcp/core.mjs';

type Rpc = Record<string, unknown>;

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

  it('辅助蜂群调不了改任务的工具', async () => {
    const server = await ready({
      sendCommand: () => Promise.resolve({}),
      role: 'executor',
      memberId: 'feng',
    });
    const reply = await call(server, 'task_publish', { title: '偷偷发布' });
    expect(reply.error).toMatchObject({ message: '未知工具：task_publish' });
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
      message: '未知工具：task_claim',
    });
    expect((await call(server, 'task_submit', { summary: 'x' })).error).toMatchObject({
      message: '未知工具：task_submit',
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
    expect(reply.result!.content[0]!.text).toContain('没拿到任务中心的回执');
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

describe('搜索笔记、读原文', () => {
  it('主脑和辅助蜂群都看得到；参数原样换成发给外壳的知识库命令', async () => {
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
