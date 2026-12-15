import { describe, expect, it } from 'vitest';
import { createAcpDriver } from '../../plugins/acp-driver/driver.mjs';
import type { AcpDriverContext, AcpDriverResources } from '../../plugins/acp-driver/driver.mjs';

const ACP_STATE_EVENT = 'acp/state';
const MEMBER_UPDATE_EVENT = 'member/update';

const REPORTED_OPTIONS = [
  {
    id: 'model',
    type: 'select',
    currentValue: 'sonnet',
    options: [
      { value: 'sonnet', name: 'Sonnet' },
      { value: 'haiku', name: 'Haiku' },
    ],
  },
  {
    id: 'effort',
    type: 'select',
    currentValue: 'default',
    options: [{ value: 'high', name: 'High' }],
  },
];

interface EmittedEvent {
  readonly type: string;
  readonly payload: Record<string, unknown>;
}

interface FakeHarness {
  readonly emitted: EmittedEvent[];
  readonly requests: { method: string; params: Record<string, unknown> }[];
  readonly startPayload: Record<string, unknown>;
  driver: ReturnType<typeof createAcpDriver>;
}

function createHarness(
  protocol: 1 | 2,
  configOptions: readonly unknown[],
  configOverrides?: Record<string, string>,
  startPayload: Record<string, unknown> = {},
  setConfigOptions: readonly unknown[] | undefined = undefined,
): FakeHarness {
  const emitted: EmittedEvent[] = [];
  const requests: { method: string; params: Record<string, unknown> }[] = [];
  const listeners = new Set<(chunk: unknown) => void>();
  const sessionId = 'config-session';
  const stdout = {
    setEncoding(): void {
      // 字符串 chunk 不需要转码。
    },
    on(event: string, listener: (chunk: unknown) => void): void {
      if (event === 'data') {
        listeners.add(listener);
      }
    },
  };
  function emitLine(line: string): void {
    for (const listener of listeners) {
      listener(`${line}\n`);
    }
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
          if (typeof message.id !== 'number' || typeof message.method !== 'string') {
            return;
          }
          const id = message.id;
          if (message.method === 'initialize') {
            emitLine(JSON.stringify({ jsonrpc: '2.0', id, result: { protocolVersion: protocol } }));
          } else if (
            message.method === 'session/new' ||
            message.method === 'session/load' ||
            message.method === 'session/resume'
          ) {
            emitLine(
              JSON.stringify({
                jsonrpc: '2.0',
                id,
                result: { sessionId, configOptions },
              }),
            );
          } else if (message.method === 'session/set_config_option') {
            requests.push({ method: message.method, params: message.params ?? {} });
            emitLine(
              JSON.stringify({
                jsonrpc: '2.0',
                id,
                result: { configOptions: setConfigOptions ?? configOptions },
              }),
            );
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
  const resources: AcpDriverResources = {
    job: { spawn: () => Promise.resolve(job) },
  };
  const ctx: AcpDriverContext = {
    emit(type, payload) {
      emitted.push({ type, payload });
    },
    on() {
      return {
        dispose(): void {
          /* 假上下文不需要释放监听 */
        },
      };
    },
  };
  const driver = createAcpDriver(ctx, resources, {
    cwd: process.cwd(),
    ...(configOverrides !== undefined ? { configOverrides } : {}),
  });
  return { emitted, requests, startPayload, driver };
}

function stateFrom(emitted: readonly EmittedEvent[]): Record<string, unknown> {
  const event = emitted.find((item) => item.type === ACP_STATE_EVENT);
  return (event?.payload['state'] ?? {}) as Record<string, unknown>;
}

function warningsFrom(emitted: readonly EmittedEvent[]): string[] {
  return emitted
    .filter((item) => item.type === MEMBER_UPDATE_EVENT && item.payload['kind'] === 'config')
    .map((item) => {
      const text = item.payload['text'];
      return typeof text === 'string' ? text : '';
    });
}

describe('ACP 会话配置选项', () => {
  it('会话状态带出成员上报的 configOptions', async () => {
    const harness = createHarness(2, REPORTED_OPTIONS);
    try {
      await harness.driver.handle({ op: 'start', ...harness.startPayload });
      expect(stateFrom(harness.emitted)['configOptions']).toEqual(REPORTED_OPTIONS);
    } finally {
      await harness.driver.dispose();
    }
  });

  it('acp/start 载荷里的 configOverrides 也按协议下发', async () => {
    const harness = createHarness(2, REPORTED_OPTIONS, undefined, {
      configOverrides: { effort: 'high' },
    });
    try {
      await harness.driver.handle({ op: 'start', ...harness.startPayload });
      expect(harness.requests).toEqual([
        {
          method: 'session/set_config_option',
          params: { sessionId: 'config-session', configId: 'effort', type: 'id', value: 'high' },
        },
      ]);
      expect(warningsFrom(harness.emitted)).toEqual([]);
    } finally {
      await harness.driver.dispose();
    }
  });

  it('v2 按 configOverrides 发 session/set_config_option，带 type id', async () => {
    const harness = createHarness(2, REPORTED_OPTIONS, {
      model: 'haiku',
      effort: 'high',
    });
    try {
      await harness.driver.handle({ op: 'start', ...harness.startPayload });
      expect(harness.requests).toEqual([
        {
          method: 'session/set_config_option',
          params: { sessionId: 'config-session', configId: 'model', type: 'id', value: 'haiku' },
        },
        {
          method: 'session/set_config_option',
          params: { sessionId: 'config-session', configId: 'effort', type: 'id', value: 'high' },
        },
      ]);
      expect(warningsFrom(harness.emitted)).toEqual([]);
    } finally {
      await harness.driver.dispose();
    }
  });

  it('v1 按 configOverrides 发 session/set_config_option，不带 type', async () => {
    const harness = createHarness(1, REPORTED_OPTIONS, {
      model: 'haiku',
      effort: 'high',
    });
    try {
      await harness.driver.handle({ op: 'start', ...harness.startPayload });
      expect(harness.requests).toEqual([
        {
          method: 'session/set_config_option',
          params: { sessionId: 'config-session', configId: 'model', value: 'haiku' },
        },
        {
          method: 'session/set_config_option',
          params: { sessionId: 'config-session', configId: 'effort', value: 'high' },
        },
      ]);
    } finally {
      await harness.driver.dispose();
    }
  });

  it('成员没报的覆盖项只警告并跳过，不抛错', async () => {
    const harness = createHarness(2, REPORTED_OPTIONS, {
      model: 'haiku',
      mode: 'plan',
    });
    try {
      await harness.driver.handle({ op: 'start', ...harness.startPayload });
      expect(harness.requests).toEqual([
        {
          method: 'session/set_config_option',
          params: { sessionId: 'config-session', configId: 'model', type: 'id', value: 'haiku' },
        },
      ]);
      expect(warningsFrom(harness.emitted)).toEqual(['警告：成员未报告配置项 mode，跳过覆盖。']);
      expect(stateFrom(harness.emitted)['configOptions']).toEqual(REPORTED_OPTIONS);
    } finally {
      await harness.driver.dispose();
    }
  });

  it('思考档不在成员报的可选值里：挑最接近的那档下发，不让会话起不来', async () => {
    const harness = createHarness(2, REPORTED_OPTIONS, { effort: 'max' });
    try {
      await harness.driver.handle({ op: 'start', ...harness.startPayload });
      expect(harness.requests).toEqual([
        {
          method: 'session/set_config_option',
          params: { sessionId: 'config-session', configId: 'effort', type: 'id', value: 'high' },
        },
      ]);
      expect(warningsFrom(harness.emitted)).toEqual([]);
    } finally {
      await harness.driver.dispose();
    }
  });

  it('思考档值完全认不出：跳过这一项并警告', async () => {
    const harness = createHarness(2, REPORTED_OPTIONS, { effort: 'turbo' });
    try {
      await harness.driver.handle({ op: 'start', ...harness.startPayload });
      expect(harness.requests).toEqual([]);
      expect(warningsFrom(harness.emitted)).toEqual([
        '警告：成员的配置项 effort 没有「turbo」这个选项，跳过覆盖，按成员自己的默认走。',
      ]);
    } finally {
      await harness.driver.dispose();
    }
  });

  it('设置响应带回新值时更新会话快照并再发一次状态', async () => {
    const updatedOptions = [
      {
        id: 'model',
        type: 'select',
        currentValue: 'haiku',
        options: [{ value: 'haiku', name: 'Haiku' }],
      },
      {
        id: 'effort',
        type: 'select',
        currentValue: 'high',
        options: [{ value: 'high', name: 'High' }],
      },
    ];
    const harness = createHarness(1, REPORTED_OPTIONS, { model: 'haiku' }, {}, updatedOptions);
    try {
      await harness.driver.handle({ op: 'start', ...harness.startPayload });
      const states = harness.emitted.filter((item) => item.type === ACP_STATE_EVENT);
      expect(states.length).toBe(2);
      expect(stateFrom(harness.emitted)['configOptions']).toEqual(updatedOptions);
    } finally {
      await harness.driver.dispose();
    }
  });
});
