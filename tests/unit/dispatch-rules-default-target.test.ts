import { describe, expect, it } from 'vitest';

interface NormalizedRules {
  chatDefaultTarget: string;
  skipped: { id: string; reason: string }[];
}

const planUrl = new URL('../../plugins/dispatch-rules/plan.mjs', import.meta.url).href;
const { normalizeRules } = (await import(planUrl)) as {
  normalizeRules: (data: unknown) => NormalizedRules;
};

const serverUrl = new URL('../../plugins/dispatch-rules/server/index.mjs', import.meta.url).href;
const { default: applyDispatchRules, defaultDispatchRules } = (await import(serverUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
  defaultDispatchRules: () => Record<string, unknown>;
};

interface Service {
  get(): Record<string, unknown>;
  set(data: unknown): Record<string, unknown>;
}

async function makeService(): Promise<Service> {
  let service: Service | null = null;
  const ctx = {
    emit: () => undefined,
    on: () => () => undefined,
  };
  const resources = {
    provide: (_name: string, value: unknown) => {
      service = value as Service;
      return { dispose: () => undefined };
    },
  };
  await applyDispatchRules(ctx, resources);
  if (service === null) throw new Error('派活服务没有提供出来');
  return service;
}

describe('派活规则 没点名时默认发给谁', () => {
  it('没配 chatDefaultTarget 时默认是风', () => {
    expect(normalizeRules({}).chatDefaultTarget).toBe('feng');
    expect(normalizeRules(defaultDispatchRules()).chatDefaultTarget).toBe('feng');
  });

  it('配成在册成员 antigravity 时读得回', () => {
    const rules = normalizeRules({
      members: [{ memberId: 'antigravity', enabled: true }],
      chatDefaultTarget: 'antigravity',
    });
    expect(rules.chatDefaultTarget).toBe('antigravity');
  });

  it('配成不在册的编号时退回风并记入 skipped', () => {
    const rules = normalizeRules({
      members: [{ memberId: 'antigravity', enabled: true }],
      chatDefaultTarget: 'not-a-member',
    });
    expect(rules.chatDefaultTarget).toBe('feng');
    expect(rules.skipped.some((entry) => entry.id === 'chatDefaultTarget')).toBe(true);
  });

  it('服务对外能读写 chatDefaultTarget', async () => {
    const service = await makeService();
    expect(service.get()['chatDefaultTarget']).toBe('feng');
    const next = service.set({
      ...defaultDispatchRules(),
      chatDefaultTarget: 'antigravity',
    });
    expect(next['chatDefaultTarget']).toBe('antigravity');
    expect(service.get()['chatDefaultTarget']).toBe('antigravity');
  });
});
