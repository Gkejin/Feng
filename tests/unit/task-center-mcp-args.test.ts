// 覆盖：plugins/dispatch/mcp 的 tools/call 参数校验（按工具 inputSchema 查必填、类型、枚举和放错层的字段）
import { describe, expect, it } from 'vitest';
import { checkToolArgs, createMcpServer } from '../../plugins/dispatch/mcp/core.mjs';

type Rpc = Record<string, unknown>;

async function ready(options: Rpc = {}) {
  const server = createMcpServer({ sendCommand: () => Promise.resolve({}), ...options });
  await server.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18' },
  });
  await server.handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' });
  return server;
}

/** 假的基座桥：记下发出的命令，按请求编号回一份 ok 的任务中心回执。 */
function bridge() {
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
                lastResult: { requestId: payload['requestId'], ok: true, error: '' },
              },
            },
          },
        },
      });
    },
  };
}

async function call(server: Awaited<ReturnType<typeof ready>>, name: string, args: Rpc = {}) {
  const reply = (await server.handleMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name, arguments: args },
  })) as { result?: { content: { text: string }[]; isError: boolean }; error?: unknown };
  const value = reply.result ? (JSON.parse(reply.result.content[0]!.text) as Rpc) : {};
  return { reply, value };
}

describe('任务中心工具的参数校验', () => {
  it('缺必填的 taskId：回 ok:false，说清缺哪个字段、该写成什么，不发命令', async () => {
    const fake = bridge();
    const server = await ready({ sendCommand: fake.sendCommand });
    const { reply, value } = await call(server, 'task_edit', {
      changes: { title: '新标题' },
      note: '改标题',
    });
    expect(reply.result?.isError).toBe(true);
    expect(value['ok']).toBeUndefined();
    expect(String(value['error'])).toMatch(/缺 taskId/);
    expect(String(value['error'])).toContain('字符串');
    expect(fake.sent).toEqual([]);
  });

  it('类型写错：changes.steps 给了字符串，回 ok:false 说清要写成数组', async () => {
    const fake = bridge();
    const server = await ready({ sendCommand: fake.sendCommand });
    const { reply, value } = await call(server, 'task_edit', {
      taskId: 't1',
      changes: { steps: '第一步' },
      note: '改步骤',
    });
    expect(reply.result?.isError).toBe(true);
    expect(String(value['error'])).toContain('changes.steps');
    expect(String(value['error'])).toContain('数组');
    expect(fake.sent).toEqual([]);
  });

  it('枚举不在范围：changes.sessionPolicy 填了别的值，回 ok:false 列出可选值', async () => {
    const fake = bridge();
    const server = await ready({ sendCommand: fake.sendCommand });
    const { reply, value } = await call(server, 'task_edit', {
      taskId: 't1',
      changes: { sessionPolicy: 'later' },
      note: '换接法',
    });
    expect(reply.result?.isError).toBe(true);
    expect(String(value['error'])).toContain('auto / new / continue');
    expect(String(value['error'])).toContain('later');
    expect(fake.sent).toEqual([]);
  });

  it('task_edit 的字段放错层：外层给了 title，提示放进 changes，不发命令、不抬版本', async () => {
    const fake = bridge();
    const server = await ready({ sendCommand: fake.sendCommand });
    const { reply, value } = await call(server, 'task_edit', {
      taskId: 't1',
      title: '新标题',
      steps: ['第一步'],
      note: '外层字段',
    });
    expect(reply.result?.isError).toBe(true);
    expect(String(value['error'])).toContain('要改的字段放进 changes 里');
    expect(fake.sent).toEqual([]);
  });

  it('外层给了不认的字段：回 ok:false 并列出这个工具收什么', async () => {
    const fake = bridge();
    const server = await ready({ sendCommand: fake.sendCommand });
    const { reply, value } = await call(server, 'task_edit', {
      taskId: 't1',
      changes: { title: '新标题' },
      note: '改标题',
      bogus: 1,
    });
    expect(reply.result?.isError).toBe(true);
    expect(String(value['error'])).toContain('不认 bogus');
    expect(fake.sent).toEqual([]);
  });

  it('参数写对的照常过：task_edit 的 changes 原样发到任务中心动作', async () => {
    const fake = bridge();
    const server = await ready({ sendCommand: fake.sendCommand });
    const args = { taskId: 't1', changes: { title: '新标题', steps: ['第一步'] }, note: '改标题' };
    const { reply, value } = await call(server, 'task_edit', args);
    expect(reply.result?.isError).toBe(false);
    expect(value['ok']).toBe(true);
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]?.['payload']).toMatchObject({
      op: 'center',
      action: 'edit',
      input: args,
    });
  });

  it('别的工具同样按定义拦：task_publish 缺 title、task_cancel 缺 reason，都回 ok:false', async () => {
    const fake = bridge();
    const server = await ready({ sendCommand: fake.sendCommand });
    const noTitle = await call(server, 'task_publish', { steps: ['第一步'] });
    expect(noTitle.reply.result?.isError).toBe(true);
    expect(String(noTitle.value['error'])).toMatch(/缺 title/);
    const noReason = await call(server, 'task_cancel', { taskId: 't1' });
    expect(noReason.reply.result?.isError).toBe(true);
    expect(String(noReason.value['error'])).toMatch(/缺 reason/);
    expect(fake.sent).toEqual([]);
    // 写对的照常过
    const published = await call(server, 'task_publish', { title: '甲', steps: ['第一步'] });
    expect(published.reply.result?.isError).toBe(false);
    expect(published.value['ok']).toBe(true);
  });

  it('maxMinutes 传 0 越界：回 ok:false，写清允许 1 到 120，不发命令', async () => {
    const fake = bridge();
    const server = await ready({ sendCommand: fake.sendCommand });
    const { reply, value } = await call(server, 'task_wait', { taskId: 't1', maxMinutes: 0 });
    expect(reply.result?.isError).toBe(true);
    expect(String(value['error'])).toContain('maxMinutes');
    expect(String(value['error'])).toContain('1 到 120');
    expect(fake.sent).toEqual([]);
  });

  it('maxMinutes 传 9999 越界：回 ok:false，写清允许 1 到 120，不发命令', async () => {
    const fake = bridge();
    const server = await ready({ sendCommand: fake.sendCommand });
    const { reply, value } = await call(server, 'task_wait', { taskId: 't1', maxMinutes: 9999 });
    expect(reply.result?.isError).toBe(true);
    expect(String(value['error'])).toContain('maxMinutes');
    expect(String(value['error'])).toContain('1 到 120');
    expect(fake.sent).toEqual([]);
  });

  it('maxMinutes 边界值 1、120 合法：同一道参数校验放行，不拦不改写', () => {
    expect(checkToolArgs('task_wait', { taskId: 't1', maxMinutes: 1 })).toBe('');
    expect(checkToolArgs('task_wait', { taskId: 't1', maxMinutes: 120 })).toBe('');
  });
});
