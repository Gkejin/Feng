import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createMcpServer } from '../../plugins/dispatch/mcp/core.mjs';
import { createOfflineBridge, readJournal } from '../../plugins/dispatch/mcp/offline.mjs';

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** 空数据文件夹：离线桥读不到库就当空，校验不通过时也不会建待写文件。 */
function dataDir(): string {
  const root = mkdtempSync(join(tmpdir(), 'feng-offline-args-'));
  made.push(root);
  return root;
}

type Bridge = ReturnType<typeof createOfflineBridge>;

/** 直接调离线桥发一条中心命令，回 lastResult（离线桥自己的回执语义）。 */
async function bridgeCall(
  bridge: Bridge,
  action: string,
  input: Record<string, unknown>,
  requestId = 'mcp-center-1-1',
) {
  const reply = (await bridge.sendCommand({
    pluginId: 'task-board',
    event: 'task-board/command',
    payload: { op: 'center', action, input, requestId },
  })) as {
    states: { 'task-board/state': { state: { center: { lastResult: Record<string, unknown> } } } };
  };
  return reply.states['task-board/state'].state.center.lastResult;
}

async function call(
  server: ReturnType<typeof createMcpServer>,
  name: string,
  args: Record<string, unknown>,
) {
  const reply = (await server.handleMessage({
    jsonrpc: '2.0',
    id: 9,
    method: 'tools/call',
    params: { name, arguments: args },
  })) as { result: { content: { text: string }[]; isError: boolean } };
  return {
    isError: reply.result.isError,
    value: JSON.parse(reply.result.content[0]!.text) as Record<string, unknown>,
  };
}

async function ready(sendCommand: (command: unknown) => Promise<unknown>) {
  const server = createMcpServer({ sendCommand, role: 'scheduler' });
  await server.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't' } },
  });
  await server.handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' });
  return server;
}

/** 待写文件里有没有行：没有文件就是 0 行。 */
function journalLines(settings: string): number {
  return readJournal(settings).length;
}

describe('风没开时先校验参数', () => {
  it('字段放错层（task_edit 把 title 写在外层）：回 ok:false 带原因，不写待写', async () => {
    const root = dataDir();
    const bridge = createOfflineBridge(root);
    const result = await bridgeCall(bridge, 'edit', {
      taskId: 't1',
      title: '外层字段',
      note: '改标题',
    });
    expect(result).toMatchObject({ ok: false, queued: false });
    expect(String(result['error'])).toContain('changes');
    expect(journalLines(join(root, '设置'))).toBe(0);
  });

  it('缺必填（task_edit 没给 note）：回 ok:false，不写待写', async () => {
    const root = dataDir();
    const bridge = createOfflineBridge(root);
    const result = await bridgeCall(bridge, 'edit', {
      taskId: 't1',
      changes: { title: '新标题' },
    });
    expect(result).toMatchObject({ ok: false });
    expect(String(result['error'])).toContain('note');
    expect(journalLines(join(root, '设置'))).toBe(0);
  });

  it('缺必填（task_cancel 没给 reason）：回 ok:false，不写待写', async () => {
    const root = dataDir();
    const bridge = createOfflineBridge(root);
    const result = await bridgeCall(bridge, 'cancel', { taskId: 't1' });
    expect(result).toMatchObject({ ok: false });
    expect(String(result['error'])).toContain('reason');
    expect(journalLines(join(root, '设置'))).toBe(0);
  });

  it('类型错（task_edit 的 changes 写成字符串）：回 ok:false，不写待写', async () => {
    const root = dataDir();
    const bridge = createOfflineBridge(root);
    const result = await bridgeCall(bridge, 'edit', {
      taskId: 't1',
      changes: '不是对象',
      note: '改',
    });
    expect(result).toMatchObject({ ok: false });
    expect(String(result['error'])).toContain('changes');
    expect(journalLines(join(root, '设置'))).toBe(0);
  });

  it('类型错（task_publish 的 steps 写成字符串）：回 ok:false，不写待写', async () => {
    const root = dataDir();
    const bridge = createOfflineBridge(root);
    const result = await bridgeCall(bridge, 'publish', {
      title: '新活',
      steps: '一步',
    });
    expect(result).toMatchObject({ ok: false });
    expect(String(result['error'])).toContain('steps');
    expect(journalLines(join(root, '设置'))).toBe(0);
  });

  it('认不得的字段（task_edit 多给一个外层键）：回 ok:false，不写待写', async () => {
    const root = dataDir();
    const bridge = createOfflineBridge(root);
    const result = await bridgeCall(bridge, 'edit', {
      taskId: 't1',
      changes: { goal: '新目标' },
      note: '改目标',
      extraField: '不认的',
    });
    expect(result).toMatchObject({ ok: false });
    expect(String(result['error'])).toContain('extraField');
    expect(journalLines(join(root, '设置'))).toBe(0);
  });

  it('合法的 task_edit：照常记下，回 ok:true、queued:true', async () => {
    const root = dataDir();
    const bridge = createOfflineBridge(root);
    const result = await bridgeCall(bridge, 'edit', {
      taskId: 't1',
      changes: { goal: '新目标' },
      note: '改目标',
    });
    expect(result).toMatchObject({ ok: true, queued: true, error: '' });
    expect(journalLines(join(root, '设置'))).toBe(1);
  });

  it('合法的 task_publish：照常记下，回 ok:true、queued:true', async () => {
    const root = dataDir();
    const bridge = createOfflineBridge(root);
    const result = await bridgeCall(bridge, 'publish', { title: '新活' });
    expect(result).toMatchObject({ ok: true, queued: true, error: '' });
    expect(journalLines(join(root, '设置'))).toBe(1);
  });

  it('MCP 层看：不合法参数当场回绝（isError、error 带原因、无 queued），不进待写', async () => {
    const root = dataDir();
    const server = await ready(createOfflineBridge(root).sendCommand);
    const { isError, value } = await call(server, 'task_edit', {
      taskId: 't1',
      changes: { title: '新标题' },
    });
    expect(isError).toBe(true);
    expect(String(value['error'])).toContain('note');
    expect(value['queued']).toBeUndefined();
    expect(journalLines(join(root, '设置'))).toBe(0);
  });

  it('MCP 层看：合法参数照常记下，带 queued:true', async () => {
    const root = dataDir();
    const server = await ready(createOfflineBridge(root).sendCommand);
    const { isError, value } = await call(server, 'task_edit', {
      taskId: 't1',
      changes: { title: '新标题' },
      note: '改',
    });
    expect(isError).toBe(false);
    expect(value).toMatchObject({ ok: true, queued: true });
    expect(journalLines(join(root, '设置'))).toBe(1);
  });
});
