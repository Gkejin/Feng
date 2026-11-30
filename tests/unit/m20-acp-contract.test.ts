import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createAcpDriver } from '../../plugins/acp-driver/driver.mjs';
import type { AcpDriverContext, AcpDriverResources } from '../../plugins/acp-driver/driver.mjs';

/** 官方 @agentclientprotocol/sdk 的 zod 校验器接口（只用到 safeParse）。 */
interface AcpZodSchema {
  safeParse(value: unknown): { success: boolean; data?: unknown };
}

interface AcpZodModule {
  zProtocolVersion: AcpZodSchema;
  zInitializeRequest: AcpZodSchema;
  zInitializeResponse: AcpZodSchema;
  zNewSessionRequest: AcpZodSchema;
  zNewSessionResponse: AcpZodSchema;
  zSessionConfigOption: AcpZodSchema;
  zSetSessionConfigOptionRequest: AcpZodSchema;
  zSetSessionConfigOptionResponse: AcpZodSchema;
}

// 发布包未附带 v1/v2 的 zod.gen.d.ts，这里用 createRequire 加载官方包里的 zod 校验器，
// 并显式标注类型，避免类型检查因缺声明而报错。pnpm 虚拟目录名带 peer 后缀，装新包后后缀会变，
// 所以按包名前缀找目录，不把后缀写死。
const nodeRequire = createRequire(import.meta.url);
const pnpmStore = fileURLToPath(new URL('../../node_modules/.pnpm/', import.meta.url));
const sdkStoreDir = readdirSync(pnpmStore).find((entry) =>
  entry.startsWith('@agentclientprotocol+sdk@2.'),
);
if (sdkStoreDir === undefined) {
  throw new Error('找不到 @agentclientprotocol/sdk@2 的 pnpm 虚拟目录');
}
const sdkZod = nodeRequire(
  join(pnpmStore, sdkStoreDir, 'node_modules/@agentclientprotocol/sdk/dist/v1/schema/zod.gen.js'),
) as AcpZodModule;

const REPORTED_OPTIONS = [
  {
    id: 'model',
    name: 'Model',
    type: 'select',
    currentValue: 'opus',
    options: [
      { value: 'opus', name: 'Opus' },
      { value: 'sonnet', name: 'Sonnet' },
    ],
  },
  {
    id: 'effort',
    name: 'Effort',
    type: 'select',
    currentValue: 'high',
    options: [
      { value: 'high', name: 'High' },
      { value: 'medium', name: 'Medium' },
    ],
  },
];

interface CapturedRequest {
  readonly method: string;
  readonly params: Record<string, unknown>;
}

interface SpawnCall {
  readonly cwd: string;
  readonly env: Record<string, string | undefined>;
}

interface HarnessEvent {
  readonly event: string;
  readonly payload: Record<string, unknown>;
}

interface MemberFixture {
  sessionMeta?: (options?: Record<string, unknown>) => unknown;
}

interface ContractHarness {
  readonly requests: CapturedRequest[];
  readonly spawnOptions: SpawnCall[];
  readonly events: HarnessEvent[];
  readonly initializeResponse: Record<string, unknown>;
  readonly newSessionResponse: Record<string, unknown>;
  readonly setConfigOptionResponse: Record<string, unknown>;
  driver: ReturnType<typeof createAcpDriver>;
}

/** 假成员按官方 v1 格式回包：协议版本号为数字，配置项编号字段为 id。 */
function createContractHarness(
  configOverrides: Record<string, string>,
  member?: MemberFixture,
): ContractHarness {
  const requests: CapturedRequest[] = [];
  const spawnOptions: SpawnCall[] = [];
  const events: HarnessEvent[] = [];
  const listeners = new Set<(chunk: unknown) => void>();
  const sessionId = 'contract-session';

  const initializeResponse = { protocolVersion: 1, agentCapabilities: {} };
  const newSessionResponse = { sessionId, configOptions: REPORTED_OPTIONS };
  const updatedOptions = REPORTED_OPTIONS.map((option) =>
    option.id === 'model' ? { ...option, currentValue: 'haiku' } : option,
  );
  const setConfigOptionResponse = { configOptions: updatedOptions };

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
          requests.push({ method: message.method, params: message.params ?? {} });
          let result: Record<string, unknown> | undefined;
          if (message.method === 'initialize') {
            result = initializeResponse;
          } else if (
            message.method === 'session/new' ||
            message.method === 'session/load' ||
            message.method === 'session/resume'
          ) {
            result = newSessionResponse;
          } else if (message.method === 'session/set_config_option') {
            result = setConfigOptionResponse;
          }
          if (result !== undefined) {
            emitLine(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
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
    job: {
      spawn: (...call: Parameters<AcpDriverResources['job']['spawn']>) => {
        const options = call[2];
        spawnOptions.push({ cwd: options.cwd, env: { ...options.env } });
        return Promise.resolve(job);
      },
    },
  };
  const ctx: AcpDriverContext = {
    emit(event: string, payload: Record<string, unknown>): void {
      events.push({ event, payload });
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
    configOverrides,
    ...(member === undefined ? {} : { resolveMember: () => member }),
  });
  return {
    requests,
    spawnOptions,
    events,
    initializeResponse,
    newSessionResponse,
    setConfigOptionResponse,
    driver,
  };
}

function requestOf(
  requests: readonly CapturedRequest[],
  method: string,
): CapturedRequest | undefined {
  return requests.find((item) => item.method === method);
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

describe('ACP 驱动契约（官方 zod 校验）', () => {
  it('驱动发出的 initialize、session/new、session/set_config_option 请求符合官方 schema', async () => {
    const harness = createContractHarness({ model: 'haiku' });
    try {
      await harness.driver.handle({ op: 'start' });

      const initialize = requestOf(harness.requests, 'initialize');
      const newSession = requestOf(harness.requests, 'session/new');
      const setConfig = requestOf(harness.requests, 'session/set_config_option');
      expect(initialize).toBeDefined();
      expect(newSession).toBeDefined();
      expect(setConfig).toBeDefined();

      expect(sdkZod.zInitializeRequest.safeParse(initialize!.params).success).toBe(true);
      expect(sdkZod.zNewSessionRequest.safeParse(newSession!.params).success).toBe(true);
      expect(sdkZod.zSetSessionConfigOptionRequest.safeParse(setConfig!.params).success).toBe(true);
    } finally {
      await harness.driver.dispose();
    }
  });

  it('启动载荷里的 allowSubSessions 透传给成员 sessionMeta', async () => {
    const calls: Record<string, unknown>[] = [];
    const sessionMeta = { claudeCode: { options: { disallowedTools: ['Task', 'Agent'] } } };
    const harness = createContractHarness(
      {},
      {
        sessionMeta(options) {
          calls.push(options ?? {});
          return sessionMeta;
        },
      },
    );
    try {
      await harness.driver.handle({
        op: 'start',
        memberId: 'claude',
        allowSubSessions: true,
      });
      await harness.driver.handle({
        op: 'start',
        memberId: 'claude',
        allowSubSessions: 'true',
      });

      expect(calls).toEqual([{ allowSubSessions: true }, { allowSubSessions: false }]);
      expect(requestOf(harness.requests, 'session/new')?.params['_meta']).toEqual(sessionMeta);
    } finally {
      await harness.driver.dispose();
    }
  });

  it('带绝对路径 cwd 的 session/new 能过官方校验器，并用于拉起成员进程', async () => {
    const cwd = fileURLToPath(new URL('../../plugins', import.meta.url));
    const harness = createContractHarness({ model: 'haiku' });
    try {
      await harness.driver.handle({ op: 'start', cwd });

      const newSession = requestOf(harness.requests, 'session/new');
      expect(newSession).toBeDefined();
      expect(newSession!.params['cwd']).toBe(cwd);
      expect(sdkZod.zNewSessionRequest.safeParse(newSession!.params).success).toBe(true);
      expect(harness.spawnOptions[0]?.cwd).toBe(cwd);
    } finally {
      await harness.driver.dispose();
    }
  });

  it('载荷里的 cwd 不是已存在绝对路径时拒绝并给出中文提示', async () => {
    const harness = createContractHarness({ model: 'haiku' });
    try {
      await expect(
        harness.driver.handle({ op: 'start', cwd: 'relative/worktree' }),
      ).rejects.toThrow('工作目录必须是绝对路径');
      expect(
        harness.events.some(
          (item) =>
            item.event === 'member/attention' &&
            textOf(item.payload['body']).includes('工作目录必须是绝对路径'),
        ),
      ).toBe(true);
      expect(requestOf(harness.requests, 'session/new')).toBeUndefined();
      expect(harness.spawnOptions.length).toBe(0);
    } finally {
      await harness.driver.dispose();
    }
  });

  it('假成员的 initialize、session/new、set_config_option 回包与配置项符合官方 schema', async () => {
    const harness = createContractHarness({ model: 'haiku' });
    try {
      await harness.driver.handle({ op: 'start' });

      expect(sdkZod.zInitializeResponse.safeParse(harness.initializeResponse).success).toBe(true);
      expect(sdkZod.zNewSessionResponse.safeParse(harness.newSessionResponse).success).toBe(true);
      expect(
        sdkZod.zSetSessionConfigOptionResponse.safeParse(harness.setConfigOptionResponse).success,
      ).toBe(true);
      for (const option of REPORTED_OPTIONS) {
        expect(sdkZod.zSessionConfigOption.safeParse(option).success).toBe(true);
      }
    } finally {
      await harness.driver.dispose();
    }
  });

  it('契约回归防护：字符串协议版本号与 configId 字段会被官方 schema 拒绝', () => {
    // 旧写法：协议版本号发字符串 'v2'，官方要求数字。
    expect(
      sdkZod.zInitializeRequest.safeParse({
        protocolVersion: 'v2',
        clientCapabilities: {},
        clientInfo: { name: 'feng', version: '0.0.0' },
      }).success,
    ).toBe(false);
    expect(sdkZod.zProtocolVersion.safeParse('2').success).toBe(false);
    expect(sdkZod.zProtocolVersion.safeParse(1).success).toBe(true);

    // 旧写法：配置项编号字段用 configId，官方 v1 要求 id。
    expect(
      sdkZod.zSessionConfigOption.safeParse({
        configId: 'model',
        name: 'Model',
        type: 'select',
        currentValue: 'opus',
        options: [],
      }).success,
    ).toBe(false);
    expect(
      sdkZod.zSessionConfigOption.safeParse({
        id: 'model',
        name: 'Model',
        type: 'select',
        currentValue: 'opus',
        options: [],
      }).success,
    ).toBe(true);
  });
});
