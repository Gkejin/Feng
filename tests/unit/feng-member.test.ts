import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

interface FengLaunch {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

interface FengRegistry {
  get(id: string): { id: string; label: string } | null;
  has(id: string): boolean;
  resolveLaunch(id: string): { command: string; args: string[] } | null;
}

interface HarnessEvent {
  event: string;
  payload: Record<string, unknown>;
}

type HarnessHandler = (payload: Record<string, unknown>) => void | Promise<void>;

const launchUrl = new URL('../../plugins/member-feng/launch.mjs', import.meta.url).href;
const registerUrl = new URL('../../plugins/member-feng/register.mjs', import.meta.url).href;
const registryUrl = new URL('../../plugins/member-registry/registry.mjs', import.meta.url).href;
const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;

const { buildFengLaunch } = (await import(launchUrl)) as {
  buildFengLaunch: (options: Record<string, unknown>) => FengLaunch;
};
const { FENG_MEMBER_ID, FENG_LABEL, registerFengMember } = (await import(registerUrl)) as {
  FENG_MEMBER_ID: string;
  FENG_LABEL: string;
  registerFengMember: (
    registry: FengRegistry,
    options?: Record<string, unknown> | (() => Record<string, unknown>),
  ) => FengRegistry;
};
const { createRegistry, sharedRegistry } = (await import(registryUrl)) as {
  createRegistry: () => FengRegistry;
  sharedRegistry: FengRegistry;
};
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const agentPath: unknown = expect.stringMatching(
  /plugins[\\/]member-feng[\\/]agent[\\/]acp-agent\.mjs$/,
);

// 每例一个自己的数据目录，几件同时跑不互相串；测完删掉。
const tempDirs: string[] = [];

function tempDataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'feng-member-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * 群消息的派活是火后不管（`void tryDispatch`）：命令一回来不代表会话已经起了。
 * 按会话编号找这一件的 start 事件，等它到了再断言，不靠固定等待。
 */
function startEventOf(harness: { events: HarnessEvent[] }, sessionId: string) {
  return harness.events.find(
    (item) =>
      item.event === 'acp/command' &&
      item.payload['op'] === 'start' &&
      item.payload['sessionId'] === sessionId,
  );
}

function makeHarness(extra: Record<string, unknown> = {}) {
  const listeners = new Map<string, HarnessHandler[]>();
  const events: HarnessEvent[] = [];
  const ctx = {
    // 跟基座一样：成员注册表插件把共享注册表登记成服务，派活插件经服务取。
    'member-registry:registry': sharedRegistry,
    emit(event: string, payload: Record<string, unknown>) {
      events.push({ event, payload });
      for (const handler of [...(listeners.get(event) ?? [])]) {
        void handler(payload);
      }
    },
    on(event: string, handler: HarnessHandler) {
      const current = listeners.get(event) ?? [];
      current.push(handler);
      listeners.set(event, current);
      return () => {
        listeners.set(
          event,
          (listeners.get(event) ?? []).filter((item) => item !== handler),
        );
      };
    },
    effect(fn: () => (() => void) | void) {
      fn();
      return () => undefined;
    },
    'settings:service': { all: () => ({ values: {} as Record<string, unknown> }) },
    ...extra,
  };
  return {
    ctx,
    events,
    async command(event: string, payload: Record<string, unknown>) {
      for (const handler of [...(listeners.get(event) ?? [])]) {
        await handler(payload);
      }
    },
  };
}

describe('风成员启动参数', () => {
  it('起风自己的 ACP 端：话、会话编号、工作目录都经 ACP 交，不拼进启动参数', () => {
    const result = buildFengLaunch({});
    expect(result.command).toBe(process.execPath);
    expect(result.args).toEqual([agentPath]);
    expect(
      JSON.stringify(buildFengLaunch({ prompt: '做一件事', sessionId: 's-42' })),
    ).not.toContain('做一件事');
  });

  it('带上模型环境变量：只收非空文字，并进启动配置；没有就不带 env', () => {
    const result = buildFengLaunch({
      env: { FENG_MODEL_ID: 'claude-sonnet-5-5', FENG_MODEL_API_KEY: '', BAD: 3 },
    });
    expect(result.env).toEqual({ FENG_MODEL_ID: 'claude-sonnet-5-5' });
    expect('env' in buildFengLaunch({})).toBe(false);
  });

  it('登记后注册表里能查到 feng，解析出的启动参数与纯函数一致', () => {
    const registry = createRegistry();
    registerFengMember(registry, { env: { FENG_MODEL_ID: 'm' } });
    expect(FENG_MEMBER_ID).toBe('feng');
    expect(FENG_LABEL).toBe('风');
    expect(registry.has('feng')).toBe(true);
    expect(registry.get('feng')?.label).toBe('风');
    expect(registry.resolveLaunch('feng')).toEqual(
      buildFengLaunch({ env: { FENG_MODEL_ID: 'm' } }),
    );
  });

  it('派活拿到 feng 时登记风的 ACP 端，话经 ACP 的 prompt 发过去', async () => {
    const harness = makeHarness();
    await applyDispatch(harness.ctx, {
      pluginDir: 'D:\\plugins\\dispatch',
      dataDir: tempDataDir(),
    });
    await harness.command('dispatch/command', {
      op: 'dispatch',
      taskId: 'feng-task-1',
      sessionId: 'feng-session-1',
      memberId: 'feng',
      title: '整理交接',
      text: '把风接进派活',
    });
    expect(sharedRegistry.resolveLaunch('feng')).toEqual(buildFengLaunch({}));
    const start = harness.events.find(
      (item) => item.event === 'acp/command' && item.payload['op'] === 'start',
    );
    expect(start?.payload['memberId']).toBe('feng');
    const prompt = harness.events.find(
      (item) => item.event === 'acp/command' && item.payload['op'] === 'prompt',
    );
    // 卡开头按派活当前口径会加交回/提交等规矩，这里只认任务标题和正文都在卡里。
    const text = prompt?.payload['text'] as string;
    expect(text).toContain('【任务卡】整理交接');
    expect(text).toContain('把风接进派活');
  });

  it('用户给风选了模型：派活从基座服务取那份配置，经环境变量交给风，事件里不带密钥', async () => {
    const key = ['sk', 'test', 'x'.repeat(20)].join('-');
    const harness = makeHarness({
      'models:feng-launch': {
        get: () => ({
          api: 'anthropic-messages',
          baseUrl: 'https://api.anthropic.com',
          model: 'claude-sonnet-5-5',
          apiKey: key,
        }),
      },
    });
    await applyDispatch(harness.ctx, {
      pluginDir: 'D:\\plugins\\dispatch',
      dataDir: tempDataDir(),
    });
    await harness.command('dispatch/command', {
      op: 'dispatch',
      taskId: 'feng-task-2',
      sessionId: 'feng-session-2',
      memberId: 'feng',
      title: '用自己的模型',
      text: '跑一件',
    });
    const launch = sharedRegistry.resolveLaunch('feng') as FengLaunch;
    expect(launch.env).toEqual({
      FENG_MODEL_API: 'anthropic-messages',
      FENG_MODEL_BASE_URL: 'https://api.anthropic.com',
      FENG_MODEL_ID: 'claude-sonnet-5-5',
      FENG_MODEL_API_KEY: key,
    });
    expect(JSON.stringify(harness.events)).not.toContain(key);
  });

  it('接上了记忆文件夹：把里面的「技能」「MCP」位置交给风；没接上就不带', async () => {
    const home = join('D:\\', '我的');
    const harness = makeHarness({ 'memory:compose': { homeDir: () => home } });
    await applyDispatch(harness.ctx, {
      pluginDir: 'D:\\plugins\\dispatch',
      dataDir: tempDataDir(),
    });
    await harness.command('dispatch/command', {
      op: 'dispatch',
      taskId: 'feng-task-memory',
      sessionId: 'feng-session-memory',
      memberId: 'feng',
      title: '用我的技能',
      text: '跑一件',
    });
    expect((sharedRegistry.resolveLaunch('feng') as FengLaunch).env).toEqual({
      FENG_EXTRA_SKILL_DIRS: join(home, '技能'),
      FENG_USER_MCP_DIR: join(home, 'MCP'),
    });

    const unset = makeHarness({ 'memory:compose': { homeDir: () => '' } });
    await applyDispatch(unset.ctx, {
      pluginDir: 'D:\\plugins\\dispatch',
      dataDir: tempDataDir(),
    });
    await unset.command('dispatch/command', {
      op: 'dispatch',
      taskId: 'feng-task-memory-unset',
      sessionId: 'feng-session-memory-unset',
      memberId: 'feng',
      title: '没接记忆',
      text: '跑一件',
    });
    expect('env' in (sharedRegistry.resolveLaunch('feng') as FengLaunch)).toBe(false);
  });

  it('管家群里的风按管家那一位的模型起，并多给它管家的修复工具；管家没选就用风这个成员的', async () => {
    const launches: Record<string, unknown> = {
      feng: {
        api: 'openai-completions',
        baseUrl: 'https://x.test/v1',
        model: 'feng-model',
        apiKey: 'k1',
      },
      butler: {
        api: 'anthropic-messages',
        baseUrl: 'https://api.anthropic.com',
        model: 'butler-model',
        apiKey: 'k2',
      },
    };
    const harness = makeHarness({
      'models:feng-launch': { get: (role?: string) => launches[role ?? 'feng'] ?? null },
    });
    await applyDispatch(harness.ctx, {
      pluginDir: 'D:\\plugins\\dispatch',
      dataDir: tempDataDir(),
    });
    await harness.command('dispatch/command', {
      op: 'groupMessage',
      groupId: 'group-butler',
      sessionId: 'c-butler',
      text: '@风 风起不来了，帮我看看',
      members: [{ id: 'feng', name: '风' }],
    });
    await vi.waitFor(() => {
      const start = startEventOf(harness, 'c-butler-feng');
      const servers = start?.payload['mcpServers'] as { env: Record<string, string> }[] | undefined;
      expect(servers?.[0]?.env).toMatchObject({
        FENG_BUTLER_TOOLS: '1',
        FENG_CONVERSATION_ID: 'c-butler',
      });
      expect((sharedRegistry.resolveLaunch('feng') as FengLaunch).env).toMatchObject({
        FENG_MODEL_ID: 'butler-model',
      });
    });

    delete launches['butler'];
    await harness.command('dispatch/command', {
      op: 'groupMessage',
      groupId: 'group-butler',
      sessionId: 'c-butler-2',
      text: '@风 再看看',
      members: [{ id: 'feng', name: '风' }],
    });
    await vi.waitFor(() => {
      expect(startEventOf(harness, 'c-butler-2-feng')).toBeDefined();
      expect((sharedRegistry.resolveLaunch('feng') as FengLaunch).env).toMatchObject({
        FENG_MODEL_ID: 'feng-model',
      });
    });
  });

  it('别的群里的风照旧用风这个成员的模型，也没有管家工具', async () => {
    const harness = makeHarness({
      'models:feng-launch': {
        get: (role?: string) =>
          role === 'butler'
            ? {
                api: 'anthropic-messages',
                baseUrl: 'https://a.test',
                model: 'butler-model',
                apiKey: 'k',
              }
            : null,
      },
    });
    await applyDispatch(harness.ctx, {
      pluginDir: 'D:\\plugins\\dispatch',
      dataDir: tempDataDir(),
    });
    await harness.command('dispatch/command', {
      op: 'groupMessage',
      groupId: 'group-work',
      sessionId: 'c-work',
      text: '@风 查个资料',
      members: [{ id: 'feng', name: '风' }],
    });
    await vi.waitFor(() => {
      const start = startEventOf(harness, 'c-work-feng');
      expect(start).toBeDefined();
      const servers = start?.payload['mcpServers'] as { env: Record<string, string> }[] | undefined;
      expect(servers?.[0]?.env['FENG_BUTLER_TOOLS']).toBeUndefined();
      expect((sharedRegistry.resolveLaunch('feng') as FengLaunch).env).toBeUndefined();
    });
  });
});
