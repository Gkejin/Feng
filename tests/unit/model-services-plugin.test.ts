import { describe, expect, it } from 'vitest';
import {
  embeddingRequest,
  KNOWLEDGE_CHAT_REUSE_FENG,
  KNOWLEDGE_CHAT_SETTING_KEY,
  KNOWLEDGE_EMBEDDING_SETTING_KEY,
  MODEL_SERVICES_SETTING_KEY,
  modelListRequest,
  parseModelServices,
} from '@feng/contracts';

const serverUrl = new URL('../../plugins/model-services/server/index.mjs', import.meta.url).href;
const { default: applyPlugin, buildModelListRequest } = (await import(serverUrl)) as {
  default: (ctx: unknown, resources: unknown) => unknown;
  buildModelListRequest: (
    type: string,
    baseUrl: string,
    apiKey: string,
  ) => { url: string; headers: Record<string, string> };
};

interface Service {
  list(): Promise<Record<string, unknown>>;
  save(input: Record<string, unknown>): Promise<Record<string, unknown>>;
  remove(input: string): Promise<Record<string, unknown>>;
  clearKey(id: string): Promise<Record<string, unknown>>;
  test(id: string): Promise<Record<string, unknown>>;
  choose(target: string, choice: string): Promise<Record<string, unknown>>;
  handle(payload: Record<string, unknown>): Promise<Record<string, unknown>>;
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

interface FetchResult {
  ok: boolean;
  status: number;
  text(): Promise<string>;
}
type FetchImpl = (url: string, init?: unknown) => Promise<FetchResult>;
interface SecretRecord {
  plaintext: string;
  providerType: string;
}

/**
 * 假的宿主代办：插件只经 askHost 传 secretRef 与服务配置，
 * 明文留在这头（相当于外壳），test 时当场发出去，回包只有 { ok, models } 或 { ok:false, reason }。
 */
function makeHostProxy(fetchImpl: FetchImpl, settings: ReturnType<typeof makeSettings>) {
  const records = new Map<number, SecretRecord>();
  const calls: { op: string; args: Record<string, unknown> }[] = [];

  /** 外壳那一头只认服务编号：从设置里查这一项，插件传的地址、密钥编号一概不看。 */
  function serviceOf(serviceId: unknown) {
    const { services } = parseModelServices(settings.values[MODEL_SERVICES_SETTING_KEY]);
    const row =
      typeof serviceId === 'string' ? services.find((item) => item.id === serviceId) : undefined;
    if (row === undefined) throw new Error('没有这项模型服务');
    return row;
  }

  // 模拟外壳专用 setKey：明文只进「本体」，不经插件。
  function setSecret(secretRef: number, plaintext: string, providerType: string) {
    records.set(secretRef, { plaintext, providerType });
  }

  async function askHost(op: string, args: Record<string, unknown>): Promise<unknown> {
    if (op !== 'modelServicesSecret') {
      throw new Error(`插件要了没声明的宿主能力：${op}`);
    }
    const sub = args['op'];
    calls.push({ op: String(sub), args: { ...args } });
    if (sub === 'status') {
      const row = records.get(serviceOf(args['serviceId']).secretRef);
      return row === undefined
        ? { state: 'unconfigured', maskedTail: null }
        : { state: 'available', maskedTail: row.plaintext.slice(-4) };
    }
    if (sub === 'clear') {
      records.delete(serviceOf(args['serviceId']).secretRef);
      return { state: 'unconfigured' };
    }
    if (sub === 'test') {
      const service = serviceOf(args['serviceId']);
      const row = records.get(service.secretRef);
      if (row === undefined) {
        return { ok: false, reason: '还没存这个服务的密钥，先存好密钥再测' };
      }
      // 明文只在本体内存里，用来当场发一次模型列表请求。
      const baseUrl = String(service.baseUrl).replace(/\/$/, '');
      const response = await fetchImpl(`${baseUrl}/models`, {
        headers: { Authorization: `Bearer ${row.plaintext}` },
      });
      if (!response.ok) return { ok: false, reason: `服务商返回 ${response.status}` };
      const body = JSON.parse(await response.text()) as { data?: { id: string }[] };
      return { ok: true, models: (body.data ?? []).map((item) => item.id) };
    }
    throw new Error(`代办不认识的操作：${String(sub)}`);
  }

  return {
    askHost,
    setSecret,
    calls,
    plaintexts: () => [...records.values()].map((row) => row.plaintext),
  };
}

async function makeHarness() {
  const settings = makeSettings();
  const fetchedUrls: string[] = [];
  const fetchImpl: FetchImpl = (url) => {
    fetchedUrls.push(url);
    return Promise.resolve({
      ok: true,
      status: 200,
      text: () => Promise.resolve(JSON.stringify({ data: [{ id: 'deepseek-chat' }] })),
    });
  };
  const host = makeHostProxy(fetchImpl, settings);
  const providedNames: string[] = [];
  let provided: Service | null = null;
  let disposeCalls = 0;

  // 命令事件和状态回执都照真插件那样走：命令进监听器，回执经 ctx.emit 出去。
  const listeners = new Set<(payload: Record<string, unknown>) => unknown>();
  const states: Record<string, unknown>[] = [];
  const ctx: Record<string, unknown> = {
    'settings:service': settings.service,
    on: (_event: string, listener: (payload: Record<string, unknown>) => unknown) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    emit: (_event: string, payload: Record<string, unknown>) => {
      states.push(payload);
    },
  };
  const resources = {
    provide(name: string, value: unknown) {
      providedNames.push(name);
      provided = value as Service;
      return {
        dispose: () => {
          disposeCalls += 1;
        },
      };
    },
    askHost: host.askHost,
  };
  const dispose = (await applyPlugin(ctx, resources)) as (() => void) | undefined;
  if (provided === null) throw new Error('插件没有提供模型服务');
  /** 发一条命令给插件，回它发出去的那条状态回执。 */
  async function command(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const listener = [...listeners][0];
    if (listener === undefined) throw new Error('插件没注册命令监听器');
    states.length = 0;
    await listener(payload);
    const receipt = states.at(-1);
    if (receipt === undefined) throw new Error('插件没发状态回执');
    return receipt;
  }

  return {
    service: provided as Service,
    settings,
    host,
    fetchedUrls,
    providedNames,
    command,
    disposeCalls: () => disposeCalls,
    dispose,
  };
}

describe('model-services 插件后端', () => {
  it('经宿主代办列、加、删、清密钥、测服务，插件进程不碰密钥明文', async () => {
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

    // 外壳专用 setKey：明文只落到「本体」，插件只拿到 secretRef。
    harness.host.setSecret(1, secret, 'openai-compatible');
    expect(harness.host.plaintexts()).toContain(secret);

    const withKey = await harness.service.list();
    expect(withKey['keys']).toMatchObject({ [id]: { state: 'available', maskedTail: '1234' } });
    expect(JSON.stringify(withKey)).not.toContain(secret);
    expect(harness.host.calls.map((call) => call.op)).toContain('status');
    const statusCall = harness.host.calls.find((call) => call.op === 'status');
    expect(statusCall?.args['serviceId']).toBe(id);

    // 测服务：插件只发 secretRef 和服务配置，拿回模型列表，全程见不到明文。
    const tested = await harness.service.test(id);
    expect(tested).toMatchObject({ ok: true, models: ['deepseek-chat'] });
    const testCall = harness.host.calls.find((call) => call.op === 'test');
    // 插件只报编号：地址和密钥编号都不从插件这边走。
    expect(testCall?.args).toEqual({ op: 'test', serviceId: id });
    expect(JSON.stringify(testCall?.args)).not.toContain(secret);
    expect(harness.fetchedUrls).toEqual(['https://api.example.com/v1/models']);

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

    const cleared = await harness.service.clearKey(id);
    expect(harness.host.plaintexts()).toEqual([]);
    expect(cleared['keys']).toMatchObject({ [id]: { state: 'unconfigured' } });
    expect(JSON.stringify(cleared)).not.toContain(secret);

    harness.host.setSecret(1, secret, 'openai-compatible');
    const removed = await harness.service.remove(id);
    expect(removed['services']).toEqual([]);
    expect(JSON.stringify(removed)).not.toContain(secret);
    expect(harness.host.plaintexts()).toEqual([]);
  });

  it('save 新建后回执里能找到新服务：编号、密钥编号都在 state 回执里', async () => {
    const harness = await makeHarness();
    const draft = {
      name: 'Anthropic',
      type: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      models: ['claude-sonnet'],
      enabled: true,
    };

    const first = await harness.command({
      op: 'save',
      requestId: 'model-services-req-1',
      service: draft,
    });
    expect(first['type']).toBe('model-services/state');
    expect(first['ok']).toBe(true);
    expect(first['requestId']).toBe('model-services-req-1');
    const firstView = first['result'] as Record<string, unknown>;
    const firstRows = firstView['services'] as Record<string, unknown>[];
    expect(firstRows).toHaveLength(1);
    expect(typeof firstRows[0]?.['id']).toBe('string');
    expect(firstRows[0]).toMatchObject({ name: 'Anthropic', secretRef: 1, enabled: true });
    expect(firstView['keys']).toMatchObject({
      [String(firstRows[0]?.['id'])]: { state: 'unconfigured' },
    });

    // 再加一条：回执里能按密钥编号最大认出刚存的那条（界面就这么挑新服务的编号）。
    const second = await harness.command({
      op: 'save',
      requestId: 'model-services-req-2',
      service: { ...draft, name: 'DeepSeek', type: 'openai-compatible' },
    });
    const secondView = second['result'] as Record<string, unknown>;
    const rows = secondView['services'] as Record<string, unknown>[];
    expect(rows).toHaveLength(2);
    const newest = [...rows].sort(
      (left, right) => Number(right['secretRef']) - Number(left['secretRef']),
    )[0];
    expect(newest).toMatchObject({ name: 'DeepSeek', secretRef: 2 });
    expect(rows.some((row) => row['id'] === newest?.['id'])).toBe(true);
    expect(harness.settings.values[MODEL_SERVICES_SETTING_KEY]).toBeDefined();
  });

  it('知识问答选了 Anthropic 的服务：回绝并说清换哪种模型', async () => {
    const harness = await makeHarness();
    const saved = await harness.service.save({
      name: 'Anthropic',
      type: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      models: ['claude-sonnet'],
      enabled: true,
    });
    const rows = saved['services'] as Record<string, unknown>[];
    const choice = `${String(rows[0]?.['id'])}/claude-sonnet`;
    const error = await harness.service.choose('knowledge', choice).then(
      () => '',
      (reason: unknown) => String(reason),
    );
    expect(error).toContain('embedding 或 bge');
    expect(error).not.toContain('向量');
    expect(error).not.toContain('嵌入模型');
    expect(harness.settings.values[KNOWLEDGE_EMBEDDING_SETTING_KEY]).toBeUndefined();
  });

  it('插件不提供 setKey：新密钥只走外壳专用通道', async () => {
    const harness = await makeHarness();
    expect((harness.service as unknown as Record<string, unknown>)['setKey']).toBeUndefined();
    await expect(
      harness.service.handle({ op: 'setKey', id: 'x', apiKey: 'sk-should-not-reach-plugin' }),
    ).rejects.toThrow('不认识');
    expect(harness.host.plaintexts()).toEqual([]);
  });

  it('只提供一个服务对象，卸载只回收一次', async () => {
    const harness = await makeHarness();
    expect(harness.providedNames).toEqual(['service']);
    await harness.service.list();
    harness.dispose?.();
    harness.dispose?.();
    expect(harness.disposeCalls()).toBe(1);
  });

  it('测连通只拼模型列表请求，明文只走请求头', () => {
    const request = buildModelListRequest('openai-compatible', 'https://api.example.com/v1/', 'k');
    expect(request.url).toBe('https://api.example.com/v1/models');
    expect(request.headers).toMatchObject({ Authorization: 'Bearer k' });
  });

  it('外壳按服务编号查地址：插件夹带的 baseUrl、secretRef 一概不用', async () => {
    const harness = await makeHarness();
    const secret = 'sk-super-secret-1234';
    const added = await harness.service.save({
      name: 'DeepSeek',
      type: 'openai-compatible',
      baseUrl: 'https://api.example.com/v1',
      models: ['deepseek-chat'],
      enabled: true,
    });
    const id = String((added['services'] as Record<string, unknown>[])[0]?.['id']);
    harness.host.setSecret(1, secret, 'openai-compatible');

    // 假装碰到坏插件多塞了地址和密钥编号：外壳仍按设置里那项发请求。
    const result = await harness.host.askHost('modelServicesSecret', {
      op: 'test',
      serviceId: id,
      baseUrl: 'https://evil.example.com',
      secretRef: 99,
      type: 'anthropic',
    });
    expect(result).toMatchObject({ ok: true, models: ['deepseek-chat'] });
    expect(harness.fetchedUrls).toEqual(['https://api.example.com/v1/models']);
  });

  it('没有这项模型服务时外壳拒掉', async () => {
    const harness = await makeHarness();
    await expect(
      harness.host.askHost('modelServicesSecret', { op: 'status', serviceId: 'svc-none' }),
    ).rejects.toThrow('没有这项模型服务');
  });

  it('本机和局域网免密服务可并存，清单里都留着且不查密钥状态', async () => {
    const harness = await makeHarness();
    const first = await harness.command({
      op: 'save',
      service: {
        name: 'Ollama',
        type: 'openai-compatible',
        baseUrl: 'http://127.0.0.1:11434/v1',
        models: ['qwen3:8b'],
        enabled: true,
      },
      noKey: true,
    });
    expect(first['ok']).toBe(true);
    const firstView = first['result'] as Record<string, unknown>;
    const firstRows = firstView['services'] as Record<string, unknown>[];
    expect(firstRows).toHaveLength(1);
    expect(firstRows[0]).toMatchObject({ id: 'ollama', secretRef: 0 });

    const second = await harness.service.save({
      name: 'LM Studio',
      type: 'openai-compatible',
      baseUrl: 'http://192.168.1.8:1234/v1',
      models: ['local-model'],
      enabled: true,
      noKey: true,
    });
    const rows = second['services'] as Record<string, unknown>[];
    expect(rows.map((row) => row['id'])).toEqual(['ollama', 'lm-studio']);
    expect(rows.map((row) => row['secretRef'])).toEqual([0, 0]);
    expect(second['keys']).toEqual({
      ollama: { state: 'optional', maskedTail: '' },
      'lm-studio': { state: 'optional', maskedTail: '' },
    });
    expect(harness.host.calls.filter((call) => call.op === 'status')).toEqual([]);
    const parsed = parseModelServices(harness.settings.values[MODEL_SERVICES_SETTING_KEY]);
    expect(parsed.problems).toEqual([]);
    expect(parsed.services.map((service) => service.secretRef)).toEqual([0, 0]);
  });

  it('空密钥时模型列表和嵌入请求都不带鉴权头', () => {
    const models = modelListRequest('openai-compatible', 'http://127.0.0.1:11434/v1', '   ');
    expect(models.url).toBe('http://127.0.0.1:11434/v1/models');
    expect('Authorization' in models.headers).toBe(false);

    const anthropic = modelListRequest('anthropic', 'http://192.168.1.8:9999', '');
    expect('x-api-key' in anthropic.headers).toBe(false);
    expect(anthropic.headers['anthropic-version']).toBe('2023-06-01');

    const embedding = embeddingRequest('http://192.168.1.8:1234/v1', '', 'bge-small', ['一句']);
    expect('Authorization' in embedding.headers).toBe(false);
    expect(embedding.headers['content-type']).toBe('application/json');
    expect(JSON.parse(embedding.body)).toMatchObject({ model: 'bge-small', input: ['一句'] });
  });

  it('知识库主力对话模型能填 feng 或选用已启用服务的模型', async () => {
    const harness = await makeHarness();
    const saved = await harness.service.save({
      name: 'Anthropic',
      type: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      models: ['claude-sonnet'],
      enabled: true,
    });
    const id = String((saved['services'] as Record<string, unknown>[])[0]?.['id']);
    const choice = `${id}/claude-sonnet`;

    const reused = await harness.service.choose('knowledgeChat', KNOWLEDGE_CHAT_REUSE_FENG);
    expect(reused['knowledgeChatModel']).toBe(KNOWLEDGE_CHAT_REUSE_FENG);
    expect(harness.settings.values[KNOWLEDGE_CHAT_SETTING_KEY]).toBe(KNOWLEDGE_CHAT_REUSE_FENG);

    const chosen = await harness.service.choose('knowledgeChat', choice);
    expect(chosen['knowledgeChatModel']).toBe(choice);
    expect(harness.settings.values[KNOWLEDGE_CHAT_SETTING_KEY]).toBe(choice);

    const cleared = await harness.service.choose('knowledgeChat', '');
    expect(cleared['knowledgeChatModel']).toBe('');
    expect(harness.settings.values[KNOWLEDGE_CHAT_SETTING_KEY]).toBe('');
  });

  it('删服务时清空指向它的知识库问答与嵌入选择', async () => {
    const harness = await makeHarness();
    const saved = await harness.service.save({
      name: 'Local',
      type: 'openai-compatible',
      baseUrl: 'http://127.0.0.1:11434/v1',
      models: ['local-chat'],
      enabled: true,
      noKey: true,
    });
    const id = String((saved['services'] as Record<string, unknown>[])[0]?.['id']);
    const choice = `${id}/local-chat`;
    await harness.service.choose('knowledgeChat', choice);
    await harness.service.choose('knowledge', choice);
    expect(harness.settings.values[KNOWLEDGE_CHAT_SETTING_KEY]).toBe(choice);
    expect(harness.settings.values[KNOWLEDGE_EMBEDDING_SETTING_KEY]).toBe(choice);

    const removed = await harness.service.remove(id);
    expect(removed['services']).toEqual([]);
    expect(harness.settings.values[KNOWLEDGE_CHAT_SETTING_KEY]).toBe('');
    expect(harness.settings.values[KNOWLEDGE_EMBEDDING_SETTING_KEY]).toBe('');
    expect(removed['knowledgeChatModel']).toBe('');
    expect(removed['knowledgeModel']).toBe('');
  });
});
