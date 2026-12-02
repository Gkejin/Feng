import { describe, expect, it } from 'vitest';
import { SESSION_ENV_EVENT } from '../../packages/contracts/src/session-env.js';
import { createAcpDriver } from './driver.mjs';
import type { AcpDriverContext, AcpDriverResources } from '../../plugins/acp-driver/driver.mjs';

interface EmittedEvent {
  readonly type: string;
  readonly payload: Record<string, unknown>;
}

interface Harness {
  readonly emitted: EmittedEvent[];
  readonly requests: { method: string; params: Record<string, unknown> }[];
  driver: ReturnType<typeof createAcpDriver>;
}

function createHarness(configOverrides?: Record<string, string>): Harness {
  const emitted: EmittedEvent[] = [];
  const requests: { method: string; params: Record<string, unknown> }[] = [];
  const listeners = new Set<(chunk: unknown) => void>();
  let modelValue = 'sonnet';
  let modeValue = 'auto';
  const options = () => [
    { id: 'model', type: 'select', currentValue: modelValue },
    {
      id: 'mode',
      type: 'select',
      value: modeValue,
      options: [
        { id: 'auto', value: 'auto', name: '不问就动手' },
        { id: 'ask', value: 'ask', name: '每次都问' },
      ],
    },
  ];
  const stdout = {
    setEncoding(): void {
      // 字符串 chunk 不需要转码。
    },
    on(event: string, listener: (chunk: unknown) => void): void {
      if (event === 'data') listeners.add(listener);
    },
  };
  function emitLine(line: string): void {
    for (const listener of listeners) listener(`${line}\n`);
  }
  const job = {
    stdin: {
      write(text: string): boolean {
        const message = JSON.parse(text) as {
          id?: number;
          method?: string;
          params?: Record<string, unknown>;
        };
        queueMicrotask(() => {
          if (typeof message.id !== 'number' || typeof message.method !== 'string') return;
          const id = message.id;
          const params = message.params ?? {};
          if (message.method === 'initialize') {
            emitLine(JSON.stringify({ jsonrpc: '2.0', id, result: { protocolVersion: 2 } }));
          } else if (
            message.method === 'session/new' ||
            message.method === 'session/load' ||
            message.method === 'session/resume'
          ) {
            emitLine(
              JSON.stringify({
                jsonrpc: '2.0',
                id,
                result: { sessionId: 'env-session', configOptions: options() },
              }),
            );
          } else if (message.method === 'session/set_config_option') {
            requests.push({ method: message.method, params });
            const value = typeof params['value'] === 'string' ? params['value'] : '';
            if (params['configId'] === 'model') modelValue = value;
            if (params['configId'] === 'mode') modeValue = value;
            emitLine(JSON.stringify({ jsonrpc: '2.0', id, result: { configOptions: options() } }));
          } else if (message.method === 'session/close') {
            emitLine(JSON.stringify({ jsonrpc: '2.0', id, result: {} }));
          }
        });
        return true;
      },
    },
    stdout,
    dispose(): Promise<void> {
      return Promise.resolve();
    },
    killParent(): void {
      // 假作业没有真实进程。
    },
  };
  const resources: AcpDriverResources = { job: { spawn: () => Promise.resolve(job) } };
  const ctx: AcpDriverContext = {
    emit(type, payload) {
      emitted.push({ type, payload });
    },
    on() {
      return {
        dispose(): void {
          // 假上下文不需要释放监听。
        },
      };
    },
  };
  const driver = createAcpDriver(ctx, resources, {
    cwd: process.cwd(),
    ...(configOverrides !== undefined ? { configOverrides } : {}),
  });
  return { emitted, requests, driver };
}

function envEvents(emitted: readonly EmittedEvent[]): EmittedEvent[] {
  return emitted.filter((item) => item.type === SESSION_ENV_EVENT);
}

describe('会话环境事件', () => {
  it('新建后发一次带工作目录的事件，改 mode 后再发一次，同值不重发', async () => {
    const harness = createHarness();
    try {
      await harness.driver.handle({ op: 'start' });
      expect(envEvents(harness.emitted)).toHaveLength(1);
      expect(envEvents(harness.emitted)[0].payload).toMatchObject({
        sessionId: 'env-session',
        memberId: 'fake-member',
        cwd: process.cwd(),
        model: 'sonnet',
        permissionMode: 'auto',
      });
      expect(typeof envEvents(harness.emitted)[0].payload['at']).toBe('number');

      await harness.driver.handle({ op: 'set-read-only', value: true });
      expect(envEvents(harness.emitted)).toHaveLength(2);
      expect(envEvents(harness.emitted)[1].payload).toMatchObject({
        sessionId: 'env-session',
        permissionMode: 'ask',
      });

      await harness.driver.handle({ op: 'set-read-only', value: true });
      expect(envEvents(harness.emitted)).toHaveLength(2);
    } finally {
      await harness.driver.dispose();
    }
  });

  it('设置 config option 成功后发新模型值，不重复发旧值', async () => {
    const harness = createHarness({ model: 'haiku' });
    try {
      await harness.driver.handle({ op: 'start' });
      expect(envEvents(harness.emitted)).toHaveLength(1);
      expect(envEvents(harness.emitted)[0].payload).toMatchObject({
        cwd: process.cwd(),
        model: 'haiku',
        permissionMode: 'auto',
      });
    } finally {
      await harness.driver.dispose();
    }
  });
});
