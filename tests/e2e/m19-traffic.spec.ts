// 覆盖：plugins/dispatch apps/ui/src/components/update
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import type { AcpDriverContext, AcpDriverResources } from '../../plugins/acp-driver/driver.mjs';
import type { AcpTrafficFrame } from '../../plugins/acp-driver/traffic.mjs';

const COMMAND_EVENT = 'acp/command';
const TRAFFIC_EVENT = 'acp-driver/traffic';
const SESSION_ID = 'm19-traffic-session';

interface EmittedEvent {
  readonly type: string;
  readonly payload: Record<string, unknown>;
}

interface Harness {
  readonly ctx: AcpDriverContext;
  readonly resources: AcpDriverResources;
  readonly emitted: EmittedEvent[];
  emitCommand(op: string, payload?: Record<string, unknown>): Promise<void>;
  readTraffic(sessionId: string): Promise<readonly AcpTrafficFrame[]>;
}

function createHarness(): Harness {
  const listeners = new Map<string, ((payload: unknown) => void)[]>();
  const emitted: EmittedEvent[] = [];
  const ctx: AcpDriverContext = {
    emit(type, payload) {
      emitted.push({ type, payload });
    },
    on(event, listener) {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
      return {
        dispose(): void {
          const index = list.indexOf(listener);
          if (index >= 0) {
            list.splice(index, 1);
          }
        },
      };
    },
  };
  const resources: AcpDriverResources = {
    job: {
      spawn(command, args, options) {
        const child: ChildProcessWithoutNullStreams = spawn(command, [...args], {
          cwd: options.cwd,
          env: { ...options.env, FAKE_AGENT_EMIT_BAD_LINE: '1' },
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        });
        return Promise.resolve({
          stdin: child.stdin,
          stdout: child.stdout,
          async dispose(): Promise<void> {
            if (child.exitCode === null) {
              child.kill();
              await new Promise<void>((resolve) => {
                child.once('exit', () => resolve());
              });
            }
          },
          killParent(): void {
            child.kill();
          },
        });
      },
    },
  };
  async function emitCommand(op: string, payload: Record<string, unknown> = {}): Promise<void> {
    // 和真实链路一致：dispatch 发命令时写明 type 与目标，base 宿主补上来源，
    // 少了这三个字段驱动会按插件命令路由把它当成发给别人的命令丢掉。
    const command = {
      ...payload,
      type: COMMAND_EVENT,
      targetPluginId: 'acp-driver',
      pluginId: 'dispatch',
      op,
    };
    const calls = (listeners.get(COMMAND_EVENT) ?? []).map((listener) =>
      Promise.resolve(listener(command)),
    );
    await Promise.all(calls);
  }
  async function readTraffic(sessionId: string): Promise<readonly AcpTrafficFrame[]> {
    await emitCommand('listTraffic', { sessionId });
    const event = [...emitted]
      .reverse()
      .find((item) => item.type === TRAFFIC_EVENT && item.payload['sessionId'] === sessionId);
    return (event?.payload['frames'] as AcpTrafficFrame[] | undefined) ?? [];
  }
  return { ctx, resources, emitted, emitCommand, readTraffic };
}

test('M19 ACP 流量：假成员一轮请求/通知/响应与坏行都能经命令事件读到', async () => {
  const harness = createHarness();
  const fakeAgent = fileURLToPath(new URL('../../tools/fake-agent/index.mjs', import.meta.url));
  const { default: apply } = await import('../../plugins/acp-driver/server/index.mjs');
  const disposePlugin = await apply(harness.ctx, harness.resources, {
    cwd: process.cwd(),
    agentCommand: process.execPath,
    agentArgs: [fakeAgent],
    resolveLaunch: () => null,
  });
  try {
    await harness.emitCommand('prompt', { sessionId: SESSION_ID, text: 'm19 traffic' });

    // 假成员的 JSON-RPC 是异步落帧的：等到请求、响应和坏行都配对齐再取快照，
    // 不能只按帧数猜一轮已经走完。
    await expect
      .poll(async () => {
        const frames = await harness.readTraffic(SESSION_ID);
        const pairedPrompt = frames.some(
          (frame) =>
            frame.direction === '发出' &&
            frame.kind === '请求' &&
            frame.method === 'session/prompt' &&
            frame.pairedWith !== null,
        );
        const response = frames.some(
          (frame) =>
            frame.direction === '收到' && frame.kind === '响应' && frame.pairedWith !== null,
        );
        const badJson = frames.some((frame) => frame.kind === '无效' && frame.errorCode === -32700);
        const badStructure = frames.some(
          (frame) => frame.kind === '无效' && frame.errorCode === -32600,
        );
        return pairedPrompt && response && badJson && badStructure;
      })
      .toBe(true);
    const frames = await harness.readTraffic(SESSION_ID);
    const request = frames.find(
      (frame) =>
        frame.direction === '发出' &&
        frame.kind === '请求' &&
        frame.method === 'session/prompt' &&
        frame.pairedWith !== null,
    );
    const notification = frames.find(
      (frame) => frame.kind === '通知' && frame.method === 'session/update',
    );
    const response = frames.find(
      (frame) =>
        frame.direction === '收到' &&
        frame.kind === '响应' &&
        frame.id === request?.id &&
        frame.pairedWith !== null,
    );
    expect(request).toBeDefined();
    expect(notification).toBeDefined();
    expect(response).toBeDefined();
    expect(request?.pairedWith).toBe(response?.seq);
    expect(response?.pairedWith).toBe(request?.seq);

    const allFrames = await harness.readTraffic(SESSION_ID);
    expect(allFrames.some((frame) => frame.kind === '无效' && frame.errorCode === -32700)).toBe(
      true,
    );
    expect(allFrames.some((frame) => frame.kind === '无效' && frame.errorCode === -32600)).toBe(
      true,
    );
  } finally {
    await disposePlugin();
  }
});
