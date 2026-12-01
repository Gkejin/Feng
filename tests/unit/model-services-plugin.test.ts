import { describe, expect, it } from 'vitest';

const serverUrl = new URL('../../plugins/model-services/server/index.mjs', import.meta.url).href;
const { default: applyPlugin, buildModelListRequest } = (await import(serverUrl)) as {
  default: (ctx: unknown, resources: unknown) => unknown;
  buildModelListRequest: (
    type: string,
    baseUrl: string,
    apiKey: string,
  ) => { url: string; headers: Record<string, string> };
};

type Service = {
  list(): Promise<Record<string, unknown>>;
  save(input: Record<string, unknown>): Promise<Record<string, unknown>>;
  remove(input: string): Promise<Record<string, unknown>>;
  setKey(id: string, apiKey: string): Promise<Record<string, unknown>>;
  clearKey(id: string): Promise<Record<string, unknown>>;
  test(id: string): Promise<Record<string, unknown>>;
  choose(target: string, choice: string): Promise<Record<string, unknown>>;
  handle(payload: Record<string, unknown>): Promise<Record<string, unknown>>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function makeSettings() {
  const values: Record<string, unknown> = {};
  const patches: Record<string, unknown>[] = [];
  const service = {
    all: () => ({ values: { ...values }, origins: {}, changedDefaults: [], problems: [] }),
    setMany: (patch: Record<string, unknown>) => {
      patches.push({ ...patch });
      Object.assign(values, patch);
      return { applied: Object.keys(patch), rejected: [] };
    },
  };
  return { service, values, patches };
}

function makeSecretService() {
  const records = new Map<number, { plaintext: string; providerType: string }>();
  const service = {
    set(request: { secretRef: number; plaintext: string; providerType: string }) {
      records.set(request.secretRef, {
        plaintext: request.plaintext,
        providerType: request.providerType,
      });
      return {
        ok: true,
        state: 'available',
        maskedTail: request.plaintext.slice(-4),
        updatedAt: 1,
      };
    },
    status(request: { secretRef: number }) {
      const row = records.get(request.secretRef);
      return row === undefined
        ? { state: 'unconfigured', maskedTail: null, updatedAt: null }
        : { state: 'available', maskedTail: row.plaintext.slice(-4), updatedAt: 1 };
    },
    clear(request: { secretRef: number }) {
      records.delete(request.secretRef);
      return { ok: true, state: 'unconfigured' };
    },
    reveal(request: { secretRef: number }) {
      const row = records.get(request.secretRef);
      return row === undefined
        ? { ok: false, state: 'unconfigured' }
        : { ok: true, plaintext: row.plaintext, providerType: row.providerType };
    },
  };
  return { service, plaintexts: () => [...records.values()].map((row) => row.plaintext) };
}

async function makeHarness() {
  const settings = makeSettings();
  const secrets = makeSecretService();
  const providedNames: string[] = [];
  let provided: Service | null = null;
  let disposeCalls = 0;

  const ctx: Record<string, unknown> = {
    'settings:service': settings.service,
    on: () => {
      throw new Error('本轮不该注册事件');
    },
  };
  const resources = {
    provide(name: string, value: unknown) {
      providedNames.push(name);
      provided = value as Service;
      return { dispose: () => { disposeCalls += 1; } };
    },
    secretService: secrets.service,
    fetch: async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ data: [{ id: 'deepseek-chat' }] }),
    }),
  };
  const dispose = await applyPlugin(ctx, resources);
  if (provided === null) throw new Error('插件没有提供模型服务');
  return {
    service: provided as Service,
    settings,
    secrets,
    providedNames,
    disposeCalls: () => disposeCalls,
    dispose,
  };
}

describe('model-services 插件后端', () => {
  it('provide 出的服务能列、加、改、删，明文密钥不出现在返回值或设置里', async () => {
    const harness = await makeHarness();
    const secret = 'sk-super-secret-1234';

    const empty = await harness.service.list();
    expect(empty['services']).toEqual([]);

    const added = await harness.service.save({
      name: 'DeepSeek',
      type: 'openai-compatible',
      baseUrl: 'https://api.example.com/v1',
      models: ['deepseek-chat'],
      enabled: true,
    });
    const rows = added['services'] as Record<string, unknown>[];
    expect(rows).toHaveLength(1);
    const id = String(rows[0]?.['id']);
    expect(id).toMatch(/^[a-z0-9-]+$/);

    const keyStatus = await harness.service.setKey(id, secret);
    expect(keyStatus['state']).toBe('available');
    expect(keyStatus['maskedTail']).toBe('1234');
    expect(harness.secrets.plaintexts()).toContain(secret);

    const withKey = await harness.service.list();
    expect(JSON.stringify(withKey)).not.toContain(secret);

    const updated = await harness.service.save({
      id,
      name: 'DeepSeek 改',
      type: 'openai-compatible',
      baseUrl: 'https://api.example.com/v1',
      models: ['deepseek-chat', 'deepseek-reasoner'],
      enabled: false,
    });
    const changed = (updated['services'] as Record<string, unknown>[])[0];
    expect(changed).toMatchObject({ id, name: 'DeepSeek 改', enabled: false, secretRef: 1 });
    expect((changed?.['models'] as string[]).length).toBe(2);

    expect(JSON.stringify(updated)).not.toContain(secret);
    expect(JSON.stringify(harness.settings.values)).not.toContain(secret);
    expect(JSON.stringify(harness.settings.patches)).not.toContain(secret);

    const removed = await harness.service.remove(id);
    expect(removed['services']).toEqual([]);
    expect(JSON.stringify(removed)).not.toContain(secret);
    expect(harness.secrets.plaintexts()).toEqual([]);
  });

  it('只提供一个服务对象，卸载只回收一次，不注册监听', async () => {
    const harness = await makeHarness();
    expect(harness.providedNames).toEqual(['service']);
    await harness.service.list();
    await harness.dispose?.();
    await harness.dispose?.();
    expect(harness.disposeCalls()).toBe(1);
  });

  it('测连通只拼模型列表请求，明文只走请求头', async () => {
    const request = buildModelListRequest('openai-compatible', 'https://api.example.com/v1/', 'k');
    expect(request.url).toBe('https://api.example.com/v1/models');
    expect(request.headers).toMatchObject({ Authorization: 'Bearer k' });
  });
});
