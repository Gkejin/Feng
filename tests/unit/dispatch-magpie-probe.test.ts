import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Magpie 探活：地址照派满风的读法从风的设置里取，TCP 连一下，结果缓存 30 秒；
 * 派活侧：走 Magpie 的风成员连不上就不起会话、任务留排队，状态变了才记一条通知。
 */
interface Endpoint {
  readonly host: string;
  readonly port: number;
}
interface ProbeOptions {
  readonly connect?: (endpoint: Endpoint) => Promise<boolean>;
  readonly now?: () => number;
}
/** 探活模块是 .mjs，这里按用到的几个导出收成有类型的形状。 */
const probeModule = (await import('../../plugins/dispatch/magpie-probe.mjs')) as unknown as {
  readonly MAGPIE_PROBE_CACHE_MS: number;
  readonly magpieAddressIn: (text: unknown) => string;
  readonly magpieEndpoint: (address: string) => Endpoint | null;
  readonly probeMagpie: (address: string, options?: ProbeOptions) => Promise<boolean>;
};
const { MAGPIE_PROBE_CACHE_MS, magpieAddressIn, magpieEndpoint, probeMagpie } = probeModule;

const WORKTREE_PATH = fileURLToPath(new URL('../../plugins', import.meta.url));
const DOWN_NOTICE =
  'Magpie 连不上，风的活先排着：去设置 > 模型服务看看地址，连上后一分钟内自动接着派';
const SETTINGS_WITH_MAGPIE = JSON.stringify({
  模型: { 服务: 'magpie', 接口: 'anthropic-messages', 地址: 'http://127.0.0.1:3425' },
});

describe('Magpie 探活本身', () => {
  it('连得上给 true，连不上或地址写坏给 false', async () => {
    const up = await probeMagpie('http://127.0.0.1:5301', { connect: () => Promise.resolve(true) });
    expect(up).toBe(true);
    const down = await probeMagpie('http://127.0.0.1:5302', {
      connect: () => Promise.resolve(false),
    });
    expect(down).toBe(false);
    const broken = await probeMagpie('不是网址', { connect: () => Promise.resolve(true) });
    expect(broken).toBe(false);
  });

  it('同一个地址 30 秒内不重探，过了 30 秒再连一次', async () => {
    let at = 1_700_000_000_000;
    let calls = 0;
    const options: ProbeOptions = {
      connect: () => {
        calls += 1;
        return Promise.resolve(true);
      },
      now: () => at,
    };
    const address = 'http://127.0.0.1:5303';
    expect(await probeMagpie(address, options)).toBe(true);
    expect(calls).toBe(1);
    at += MAGPIE_PROBE_CACHE_MS - 1;
    expect(await probeMagpie(address, options)).toBe(true);
    expect(calls).toBe(1);
    at += 2;
    expect(await probeMagpie(address, options)).toBe(true);
    expect(calls).toBe(2);
  });

  it('没配地址当作不用探，不去连', async () => {
    let calls = 0;
    expect(
      await probeMagpie('', {
        connect: () => {
          calls += 1;
          return Promise.resolve(true);
        },
      }),
    ).toBe(true);
    expect(calls).toBe(0);
  });

  it('从风的设置里读 Magpie 地址，没有这一段或读坏了给空串', () => {
    expect(magpieAddressIn(SETTINGS_WITH_MAGPIE)).toBe('http://127.0.0.1:3425');
    expect(magpieAddressIn('{"工具":{"read":true}}')).toBe('');
    expect(magpieAddressIn('{坏掉的')).toBe('');
    expect(magpieAddressIn('')).toBe('');
    expect(magpieEndpoint('http://127.0.0.1:3425')?.port).toBe(3425);
    expect(magpieEndpoint('http://127.0.0.1')?.port).toBe(80);
    expect(magpieEndpoint('不是网址')).toBeNull();
  });
});

describe('派活起风成员前先探 Magpie', () => {
  it('连不上：不起会话、任务留在排队，并记一条通知', async () => {
    const asked: string[] = [];
    const harness = await makeHarness({
      settingsText: SETTINGS_WITH_MAGPIE,
      probe: (address: string) => {
        asked.push(address);
        return Promise.resolve(false);
      },
    });
    await harness.dispatch('feng', 'task-1');
    expect(harness.starts).toHaveLength(0);
    expect(harness.prompts).toHaveLength(0);
    expect(asked).toEqual(['http://127.0.0.1:3425']);
    expect(harness.notices.filter((item) => item['message'] === DOWN_NOTICE)).toHaveLength(1);
  });

  it('状态不变不重复通知：连不上时再派一件也不重复记', async () => {
    const harness = await makeHarness({
      settingsText: SETTINGS_WITH_MAGPIE,
      probe: () => Promise.resolve(false),
    });
    await harness.dispatch('feng', 'task-1');
    await harness.dispatch('feng', 'task-2');
    expect(harness.starts).toHaveLength(0);
    expect(harness.notices.filter((item) => item['message'] === DOWN_NOTICE)).toHaveLength(1);
  });

  it('连得上：照旧起会话、发话', async () => {
    const harness = await makeHarness({
      settingsText: SETTINGS_WITH_MAGPIE,
      probe: () => Promise.resolve(true),
    });
    await harness.dispatch('feng', 'task-1');
    expect(harness.starts).toHaveLength(1);
    expect(harness.starts[0]?.['memberId']).toBe('feng');
    expect(harness.prompts).toHaveLength(1);
    expect(harness.notices.filter((item) => item['message'] === DOWN_NOTICE)).toHaveLength(0);
  });

  it('别的成员不探：探活函数一次都不调，照旧起会话', async () => {
    let calls = 0;
    const harness = await makeHarness({
      settingsText: SETTINGS_WITH_MAGPIE,
      probe: () => {
        calls += 1;
        return Promise.resolve(false);
      },
    });
    await harness.dispatch('fake-member', 'task-1');
    expect(calls).toBe(0);
    expect(harness.starts).toHaveLength(1);
  });

  it('风改用自己接入的模型服务时不探：请求不经过 Magpie', async () => {
    let calls = 0;
    const harness = await makeHarness({
      settingsText: SETTINGS_WITH_MAGPIE,
      fengLaunch: {
        api: 'anthropic-messages',
        baseUrl: 'https://api.example.com',
        model: 'some-model',
        apiKey: 'k',
      },
      probe: () => {
        calls += 1;
        return Promise.resolve(false);
      },
    });
    await harness.dispatch('feng', 'task-1');
    expect(calls).toBe(0);
    expect(harness.starts).toHaveLength(1);
  });

  it('风的设置里没接 Magpie 时不探', async () => {
    let calls = 0;
    const harness = await makeHarness({
      settingsText: '{"工具":{"read":true}}',
      probe: () => {
        calls += 1;
        return Promise.resolve(false);
      },
    });
    await harness.dispatch('feng', 'task-1');
    expect(calls).toBe(0);
    expect(harness.starts).toHaveLength(1);
  });

  it('风的设置文件不存在时回空串、没有未处理的拒绝，体检那一项报不探', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      const harness = await makeHarness({
        settingsMissing: true,
        probe: () => Promise.resolve(false),
      });
      const result = await harness.probeButlerModel();
      expect(result).toEqual({ magpie: false });
      expect(unhandled).toHaveLength(0);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('设置文件在时读出地址，体检那一项拿到的地址不是空串', async () => {
    const harness = await makeHarness({
      settingsText: SETTINGS_WITH_MAGPIE,
      probe: () => Promise.resolve(true),
    });
    const result = await harness.probeButlerModel();
    expect(result['magpie']).toBe(true);
    expect(result['address']).toBe('http://127.0.0.1:3425');
  });

  it('设置读得慢时两件活一起来：后到的等同一份地址，不读成空串直接起会话', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = () => resolve();
    });
    const asked: string[] = [];
    const harness = await makeHarness({
      settingsText: SETTINGS_WITH_MAGPIE,
      readTextGate: gate,
      probe: (address: string) => {
        asked.push(address);
        return Promise.resolve(false);
      },
    });
    // 第一件读到一半（设置还没回来）就派第二件：它不能把地址读成空串、当没接 Magpie 直接起会话。
    const first = harness.dispatch('feng', 'task-1');
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    const second = harness.dispatch('feng', 'task-2');
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    release();
    await Promise.all([first, second]);
    expect(harness.starts).toHaveLength(0);
    expect(asked).toEqual(['http://127.0.0.1:3425', 'http://127.0.0.1:3425']);
  });
});

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;

interface Harness {
  readonly starts: Record<string, unknown>[];
  readonly prompts: Record<string, unknown>[];
  readonly notices: Record<string, unknown>[];
  dispatch(memberId: string, taskId: string): Promise<void>;
  probeButlerModel(): Promise<Record<string, unknown>>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

/** 派活插件跑起来的桩：带 Magpie 地址的设置文件、能换的探活函数、工作副本的空壳。 */
async function makeHarness(options: {
  settingsText?: string;
  settingsMissing?: boolean;
  fengLaunch?: unknown;
  probe?: (address: string) => Promise<boolean>;
  /** 设置文件读得慢：等它解开才回内容，用来排「读盘还没回来又派一件」。 */
  readTextGate?: Promise<void>;
}): Promise<Harness> {
  const listeners = new Map<string, Listener[]>();
  const starts: Record<string, unknown>[] = [];
  const prompts: Record<string, unknown>[] = [];
  const notices: Record<string, unknown>[] = [];
  const settingsText = options.settingsText ?? '';
  const settingsMissing = options.settingsMissing ?? false;
  const fs = () => ({
    exists: () => false,
    readText: (path: string) => {
      const isSettings = String(path).endsWith('设置.json');
      if (isSettings && settingsMissing) {
        return Promise.reject(new Error('ENOENT: 设置.json'));
      }
      const text = Promise.resolve(isSettings ? settingsText : '');
      // 只让读设置这一步慢下来：插件装载时读别的文件照旧立刻回。
      return isSettings && options.readTextGate !== undefined
        ? options.readTextGate.then(() => text)
        : text;
    },
    writeTextAtomic: () => undefined,
  });
  const ctx: Record<string, unknown> = {
    emit(event: string, payload: Record<string, unknown>): void {
      if (event === 'acp/command' && isRecord(payload)) {
        if (payload['op'] === 'start') starts.push(payload);
        if (payload['op'] === 'prompt') prompts.push(payload);
      }
      if (event === 'dispatch/notice' && isRecord(payload)) notices.push(payload);
      for (const handler of [...(listeners.get(event) ?? [])]) void handler(payload);
    },
    on(event: string, handler: Listener) {
      listeners.set(event, [...(listeners.get(event) ?? []), handler]);
      return () => undefined;
    },
    effect(run: () => (() => void) | void) {
      run();
      return () => undefined;
    },
    fs,
    'settings:service': { all: () => ({ values: {} }) },
    'worktrees:store': {
      list: () => [],
      getById: (id: string) => (id === 'wt-1' ? { id, worktreePath: WORKTREE_PATH } : null),
      getByTask: () => null,
    },
    ...(options.fengLaunch === undefined
      ? {}
      : { 'models:feng-launch': { get: () => options.fengLaunch } }),
  };
  let service: Record<string, unknown> | null = null;
  await applyDispatch(ctx, {
    dataDir: '/data/dispatch',
    pluginDir: '/plugins/dispatch',
    timer: { setInterval: () => ({ dispose: () => undefined }) },
    provide: (name: string, value: unknown) => {
      if (name === 'service') service = value as Record<string, unknown>;
    },
    ...(options.probe === undefined ? {} : { magpieProbe: options.probe }),
  });
  return {
    starts,
    prompts,
    notices,
    async probeButlerModel(): Promise<Record<string, unknown>> {
      return await (service?.['probeButlerModel'] as () => Promise<Record<string, unknown>>)();
    },
    async dispatch(memberId: string, taskId: string): Promise<void> {
      for (const handler of [...(listeners.get('dispatch/command') ?? [])]) {
        await handler({
          op: 'dispatch',
          taskId,
          sessionId: `session-${taskId}`,
          memberId,
          title: '整理周报',
          text: '把本周做完的列出来',
          worktree: 'wt-1',
        });
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    },
  };
}
