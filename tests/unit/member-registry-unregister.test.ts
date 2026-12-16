/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return */
// 覆盖：plugins/member-registry、plugins/member-claude、plugins/member-codex、plugins/member-antigravity、plugins/member-feng、plugins/member-marvis
/**
 * 成员插件关掉后要从成员登记表撤下、再开时放回（核心缺陷第 2 项，已完成）。
 * 注册表用真的 createRegistry / defaultRegistry，五个成员插件用真的入口，只造最小的 ctx 与 resources。
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { createRegistry, defaultRegistry, BUILTIN_MEMBER_IDS } =
  await import('../../plugins/member-registry/registry.mjs');
const registryPlugin = await import('../../plugins/member-registry/server/index.mjs');
// 风成员的登记函数没有类型声明：照 feng-member.test.ts 的做法按地址导入，只取要用的形状。
const registerUrl = new URL('../../plugins/member-feng/register.mjs', import.meta.url).href;
const { registerFengMember } = (await import(registerUrl)) as {
  registerFengMember: (registry: unknown, options?: Record<string, unknown>) => unknown;
};

type Registry = ReturnType<typeof createRegistry>;
type Cleanup = () => void | Promise<void>;
type Apply = (ctx: unknown, resources: unknown) => Promise<Cleanup>;

const MEMBER_REGISTRY_SERVICE = 'member-registry:registry';

function ids(registry: Registry): string[] {
  return registry.list().map((member: { id: string }) => member.id);
}

/** 最小插件上下文：on/emit 走内存，服务经 reflect.get 取（和基座里可选依赖的取法一样）。 */
function makeCtx(services: Record<string, unknown>, dataDir: string) {
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const emitted: { event: string; payload: any }[] = [];
  const ctx: Record<string, unknown> = {
    ...services,
    reflect: {
      get(name: string) {
        return services[name];
      },
    },
    on(event: string, handler: (payload: unknown) => void) {
      const set = listeners.get(event) ?? new Set();
      listeners.set(event, set);
      set.add(handler);
      return () => {
        set.delete(handler);
      };
    },
    emit(event: string, payload: unknown) {
      emitted.push({ event, payload });
      for (const handler of [...(listeners.get(event) ?? [])]) handler(payload);
    },
    fs() {
      return {
        readText: () => Promise.reject(new Error('测试里不读文件')),
        writeText: () => Promise.resolve(),
        writeTextAtomic: () => Promise.resolve(),
        exists: () => Promise.resolve(false),
        mkdir: () => Promise.resolve(),
        list: () => Promise.resolve([]),
        remove: () => Promise.resolve(),
        trash: () => Promise.resolve(),
      };
    },
  };
  return { ctx, emitted, dataDir };
}

function makeResources(dataDir: string) {
  return {
    dataDir,
    homeDir: dataDir,
    provide: () => ({ dispose: () => undefined }),
    exec: { run: () => Promise.resolve({ code: 1, stdout: '', stderr: '', timedOut: false }) },
  };
}

/** 注册表里先有默认成员和派活登记的风，和真应用开机后一样。 */
function startupRegistry(): Registry {
  const registry = defaultRegistry();
  registerFengMember(registry, {});
  return registry;
}

async function loadApply(path: string): Promise<Apply> {
  const module = (await import(path)) as { default: Apply };
  return module.default;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('注册表撤销能力', () => {
  it('register 交回撤销函数：撤一次就从名单里删掉，再调什么也不做', () => {
    const registry = createRegistry();
    const changes = vi.fn();
    registry.onChange(changes);
    const unregister = registry.register('custom', { label: '自定义', command: 'x' });
    expect(registry.has('custom')).toBe(true);
    expect(unregister()).toBe(true);
    expect(registry.has('custom')).toBe(false);
    expect(registry.resolveLaunch('custom')).toBeNull();
    expect(unregister()).toBe(false);
    expect(changes).toHaveBeenCalledTimes(2);
  });

  it('旧的撤销函数不撤别人用同一编号后来登记的那份', () => {
    const registry = createRegistry();
    const first = registry.register('custom', { label: '第一版', command: 'a' });
    registry.register('custom', { label: '第二版', command: 'b' });
    expect(first()).toBe(false);
    expect(registry.get('custom')?.label).toBe('第二版');
  });

  it('unregister 只撤自定义成员，内置成员一律不撤', () => {
    const registry = defaultRegistry();
    registry.register('custom', { label: '自定义', command: 'x' });
    expect(registry.unregister('custom')).toBe(true);
    expect(registry.has('custom')).toBe(false);
    for (const id of ['claude', 'codex', 'antigravity', 'fake']) {
      expect(registry.unregister(id)).toBe(false);
      expect(registry.has(id)).toBe(true);
    }
    expect(BUILTIN_MEMBER_IDS).toEqual(
      expect.arrayContaining(['claude', 'codex', 'antigravity', 'feng', 'marvis']),
    );
    expect(registry.unregister('not-there')).toBe(false);
  });

  it('withdraw 撤出名单、定义停着，reinstate 原样放回', () => {
    const registry = defaultRegistry();
    const before = registry.get('claude');
    expect(registry.withdraw(['claude'])).toEqual(['claude']);
    expect(registry.has('claude')).toBe(false);
    expect(registry.get('claude')).toBeNull();
    expect(registry.resolveLaunch('claude')).toBeNull();
    expect(registry.reinstate(['claude'])).toEqual(['claude']);
    expect(registry.get('claude')).toBe(before);
    expect(registry.reinstate(['claude'])).toEqual([]);
  });

  it('撤下期间别处再登记同一编号只更新停着的那份，放回时用新的', () => {
    const registry = startupRegistry();
    registry.withdraw('feng');
    registerFengMember(registry, { env: { FENG_MODEL_ID: 'new' } });
    expect(registry.has('feng')).toBe(false);
    registry.reinstate('feng');
    expect(registry.has('feng')).toBe(true);
    expect(registry.resolveLaunch('feng')?.env?.['FENG_MODEL_ID']).toBe('new');
  });

  it('本来不在名单里的编号先记成撤下：关着期间有人登记也不进名单', () => {
    const registry = createRegistry();
    expect(registry.withdraw(['late'])).toEqual([]);
    registry.register('late', { label: '晚到', command: 'x' });
    expect(registry.has('late')).toBe(false);
    expect(registry.reinstate(['late'])).toEqual(['late']);
    expect(registry.has('late')).toBe(true);
  });
});

describe('成员插件关掉后撤下、再开时放回', () => {
  const cases: { plugin: string; members: string[] }[] = [
    { plugin: 'member-claude', members: ['claude'] },
    { plugin: 'member-codex', members: ['codex'] },
    { plugin: 'member-antigravity', members: ['antigravity', 'antigravity-claude'] },
    { plugin: 'member-feng', members: ['feng'] },
  ];

  for (const { plugin, members } of cases) {
    it(`${plugin}：关掉后名单里没有 ${members.join('、')}，再开又回来`, async () => {
      const registry = startupRegistry();
      const dataDir = mkdtempSync(join(tmpdir(), `feng-${plugin}-`));
      const apply = await loadApply(`../../plugins/${plugin}/server/index.mjs`);
      const { ctx } = makeCtx({ [MEMBER_REGISTRY_SERVICE]: registry }, dataDir);

      const cleanup = await apply(ctx, makeResources(dataDir));
      expect(ids(registry)).toEqual(expect.arrayContaining(members));
      await cleanup();
      for (const id of members) expect(registry.has(id)).toBe(false);
      // 别的成员不受影响。
      expect(registry.has(plugin === 'member-claude' ? 'codex' : 'claude')).toBe(true);

      const cleanupAgain = await apply(ctx, makeResources(dataDir));
      expect(ids(registry)).toEqual(expect.arrayContaining(members));
      await cleanupAgain();
    });
  }

  it('没装成员注册表时成员插件照常起停，不报错', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'feng-member-no-registry-'));
    const apply = await loadApply('../../plugins/member-claude/server/index.mjs');
    const { ctx } = makeCtx({}, dataDir);
    const cleanup = await apply(ctx, makeResources(dataDir));
    await expect(Promise.resolve(cleanup())).resolves.toBeUndefined();
  });

  it('member-marvis：关掉后撤出名单，再开重新登记', async () => {
    vi.stubEnv('FENG_MARVIS_FAKE', '1');
    const registry = startupRegistry();
    const dataDir = mkdtempSync(join(tmpdir(), 'feng-member-marvis-'));
    const apply = await loadApply('../../plugins/member-marvis/server/index.mjs');
    const { ctx } = makeCtx({ [MEMBER_REGISTRY_SERVICE]: registry }, dataDir);

    const cleanup = await apply(ctx, makeResources(dataDir));
    expect(registry.has('marvis')).toBe(true);
    await cleanup();
    expect(registry.has('marvis')).toBe(false);
    expect(registry.has('claude')).toBe(true);

    const cleanupAgain = await apply(ctx, makeResources(dataDir));
    expect(registry.has('marvis')).toBe(true);
    await cleanupAgain();
    expect(registry.has('marvis')).toBe(false);
  });
});

describe('成员注册表插件：经消息撤销', () => {
  it('内置成员经消息撤销被拒并写清原因，自定义成员能撤', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'feng-member-registry-'));
    const { ctx, emitted } = makeCtx({}, dataDir);
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const cleanup: Cleanup = await registryPlugin.default(
      ctx as unknown as Parameters<typeof registryPlugin.default>[0],
      makeResources(dataDir),
    );
    try {
      const results = () =>
        emitted
          .filter((item) => item.event === 'member-registry/command-result')
          .map((item) => item.payload);

      (ctx as any).emit('member-registry/command', { op: 'unregister', memberId: 'claude' });
      expect(results().at(-1)).toMatchObject({ op: 'unregister', memberId: 'claude', ok: false });
      expect(results().at(-1).reason).toContain('内置成员');

      (ctx as any).emit('member-registry/command', {
        op: 'register',
        memberId: 'custom-unregister-probe',
        definition: { label: '探针', command: 'probe' },
      });
      const listed = () =>
        emitted
          .filter((item) => item.event === 'member-registry/state')
          .at(-1)
          ?.payload.members.map((member: { id: string }) => member.id);
      expect(listed()).toContain('custom-unregister-probe');

      (ctx as any).emit('member-registry/command', {
        op: 'unregister',
        memberId: 'custom-unregister-probe',
      });
      expect(results().at(-1)).toMatchObject({ memberId: 'custom-unregister-probe', ok: true });
      expect(listed()).not.toContain('custom-unregister-probe');
      expect(listed()).toContain('claude');
    } finally {
      await cleanup();
      stderr.mockRestore();
    }
  });

  it('validateUnregistration 拦空编号与内置成员', () => {
    expect(registryPlugin.validateUnregistration('')).toMatchObject({ ok: false });
    expect(registryPlugin.validateUnregistration('marvis')).toMatchObject({ ok: false });
    expect(registryPlugin.validateUnregistration('custom')).toEqual({ ok: true, reason: '' });
  });
});

describe('关掉的成员插件，重启后不回到派活名单', () => {
  it('注册表装载时按设置里关掉的插件撤出成员；那个插件再开时放回', async () => {
    const { sharedRegistry } = await import('../../plugins/member-registry/registry.mjs');
    const dataDir = mkdtempSync(join(tmpdir(), 'feng-member-registry-disabled-'));
    // 重启后的样子：设置里 member-claude、member-feng 关着，它们不装载、不会自己撤。
    const settings = {
      get: (key: string) =>
        key === 'plugins.disabled' ? ['member-claude', 'member-feng'] : undefined,
    };
    const { ctx } = makeCtx({ 'settings:service': settings }, dataDir);
    const cleanup: Cleanup = await registryPlugin.default(
      ctx as unknown as Parameters<typeof registryPlugin.default>[0],
      makeResources(dataDir),
    );
    try {
      expect(sharedRegistry.has('claude')).toBe(false);
      expect(sharedRegistry.resolveLaunch('claude')).toBeNull();
      expect(sharedRegistry.has('codex')).toBe(true);
      // 派活起来照常登记风：风成员插件关着，只停在撤下的那份里，不进名单。
      registerFengMember(sharedRegistry, {});
      expect(sharedRegistry.has('feng')).toBe(false);

      // 用户再打开 Claude 成员插件：它 apply 时放回。
      const apply = await loadApply('../../plugins/member-claude/server/index.mjs');
      const member = makeCtx({ [MEMBER_REGISTRY_SERVICE]: sharedRegistry }, dataDir);
      const stopMember = await apply(member.ctx, makeResources(dataDir));
      expect(sharedRegistry.has('claude')).toBe(true);
      await stopMember();
    } finally {
      await cleanup();
      sharedRegistry.reinstate(['claude', 'feng']);
    }
  });

  it('设置服务没 inject、直接读会抛时，借 reflect 取到关掉的插件照样撤', async () => {
    const { sharedRegistry } = await import('../../plugins/member-registry/registry.mjs');
    const dataDir = mkdtempSync(join(tmpdir(), 'feng-member-registry-reflect-'));
    const settings = {
      get: (key: string) => (key === 'plugins.disabled' ? ['member-claude'] : undefined),
    };
    const { ctx } = makeCtx({ 'settings:service': settings }, dataDir);
    // 真实内核里 optional 的服务不 inject：直接读属性抛「without inject」，只有 reflect 取得到。
    const strict = new Proxy(ctx, {
      get(target, key, receiver) {
        if (key === 'settings:service') throw new Error('cannot get property without inject');
        return Reflect.get(target, key, receiver) as unknown;
      },
    });
    const cleanup: Cleanup = await registryPlugin.default(
      strict as unknown as Parameters<typeof registryPlugin.default>[0],
      makeResources(dataDir),
    );
    try {
      expect(sharedRegistry.has('claude')).toBe(false);
      expect(sharedRegistry.has('codex')).toBe(true);
    } finally {
      await cleanup();
      sharedRegistry.reinstate(['claude']);
    }
  });
});
