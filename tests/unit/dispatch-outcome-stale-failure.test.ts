import { describe, expect, it } from 'vitest';
import { createMcpServer } from '../../plugins/dispatch/mcp/core.mjs';

type Rpc = Record<string, unknown>;

/** 拼一份派活状态快照：失败、派活记录都可按用例给定。 */
function snapshot(failures: Rpc[], records: Rpc[] = []): Rpc {
  return {
    states: {
      'dispatch/state': {
        state: {
          dispatchFailures: failures,
          dispatchRecords: records,
          deferredTaskIds: [],
        },
      },
    },
  };
}

/** 走真实的 MCP 回执路径：握手后调一次 dispatch_task，取出回执。 */
async function dispatchResult(sendCommand: () => Promise<unknown>, taskId = 't2149') {
  let clock = Date.now();
  const server = createMcpServer({
    sendCommand,
    // 假时钟：派活确认那 20 秒里睡一下就把钟拨过去，不真等。
    now: () => clock,
    sleep: (ms: number) => {
      clock += ms;
      return Promise.resolve();
    },
  });
  await server.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18' },
  });
  await server.handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' });
  const response = (await server.handleMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'dispatch_task', arguments: { taskId, title: '重派', text: '再派一次' } },
  })) as { result: { content: { text: string }[]; isError: boolean } };
  return {
    isError: response.result.isError,
    value: JSON.parse(response.result.content[0]!.text) as Rpc,
  };
}

describe('重派同一件的回执只认这次派出之后的失败', () => {
  /** 上一次派活留下的起会话超时失败（at 远早于这次发命令的时刻）。 */
  const oldFailure = (at: number): Rpc => ({
    id: 'dispatch-failure-6',
    taskId: 't2149',
    at,
    status: 'failed',
    reasons: ['起会话超时'],
  });

  it('旧失败还在、这次已写派活记录：回 dispatched，不带旧失败原因', async () => {
    const { isError, value } = await dispatchResult(() =>
      Promise.resolve(
        snapshot([oldFailure(Date.now() - 60_000)], [{ taskId: 't2149', at: Date.now() }]),
      ),
    );
    expect(isError).toBe(false);
    expect(value['status']).toBe('dispatched');
    expect(value['failure']).toBeUndefined();
    expect(JSON.stringify(value)).not.toContain('起会话超时');
  });

  it('旧失败还在、这次一直没有派活记录：报这次没下落，不拿旧失败充数', async () => {
    const { isError, value } = await dispatchResult(() =>
      Promise.resolve(snapshot([oldFailure(Date.now() - 60_000)])),
    );
    expect(isError).toBe(true);
    expect(value['status']).toBe('failed');
    expect(String(value['error'])).toContain('没留下任何记录');
    expect(JSON.stringify(value)).not.toContain('起会话超时');
  });

  it('同编号的旧失败与本次新失败并存时，认新的不认旧的', async () => {
    const { isError, value } = await dispatchResult(() =>
      Promise.resolve(
        snapshot(
          [
            oldFailure(Date.now() - 60_000),
            {
              taskId: 't2149',
              at: new Date().toISOString(),
              status: 'failed',
              reasons: ['这次起会话又超时'],
            },
          ],
          [{ taskId: 't2149', at: Date.now() }],
        ),
      ),
    );
    expect(isError).toBe(true);
    expect(value['status']).toBe('failed');
    expect(JSON.stringify(value)).toContain('这次起会话又超时');
    expect(JSON.stringify(value)).not.toContain('起会话超时');
  });

  it('这次派出之后才记下的失败照旧回 failed 带原因（ISO 时间的失败记录）', async () => {
    // 失败在 sendCommand（即发命令）时才写进回执，at 落在发命令之后。
    const { isError, value } = await dispatchResult(() =>
      Promise.resolve(
        snapshot([
          {
            taskId: 't2149',
            at: new Date().toISOString(),
            status: 'failed',
            reasons: ['规则拦下'],
          },
        ]),
      ),
    );
    expect(isError).toBe(true);
    expect(value['status']).toBe('failed');
    expect(JSON.stringify(value)).toContain('规则拦下');
  });
});
