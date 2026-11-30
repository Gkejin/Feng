import { describe, expect, it } from 'vitest';
import {
  BUTLER_MODEL_SETTING_KEY,
  FENG_MODEL_SETTING_KEY,
  MODEL_SERVICES_SETTING_KEY,
  serializeModelServices,
  type ButlerSecretClearResult,
  type ButlerSecretRefRequest,
  type ButlerSecretRevealResult,
  type ButlerSecretSetRequest,
  type ButlerSecretSetResult,
  type ButlerSecretStatus,
  type ModelService,
} from '@feng/contracts';
import {
  handleModelServicesCommand,
  testModelService,
  type ModelServiceKeyStatus,
  type ModelServicesDeps,
  type ModelServicesView,
} from './model-services';

/** 记下发的每个请求，用来断言只用 GET 列模型、不带任何提示词。 */
interface RecordedRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
}

interface FakeWorld {
  values: Record<string, unknown>;
  secrets: Map<number, { readonly plaintext: string; readonly providerType: string }>;
  requests: RecordedRequest[];
  responseStatus: number;
  responseBody: unknown;
  /** 原样回给 testModelService 的响应体，模拟服务商返回非 JSON。 */
  rawText: string | null;
  failConnect: boolean;
}

function createWorld(): FakeWorld {
  return {
    values: {},
    secrets: new Map(),
    requests: [],
    responseStatus: 200,
    responseBody: { data: [{ id: 'deepseek-chat' }, { id: 'deepseek-reasoner' }] },
    rawText: null,
    failConnect: false,
  };
}

function createDeps(world: FakeWorld): ModelServicesDeps {
  const maskedTail = (plaintext: string): string =>
    plaintext.length <= 4 ? '••••' : `••••${plaintext.slice(-4)}`;
  const fetchImpl: typeof fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    world.requests.push({
      url,
      method: init?.method ?? 'GET',
      headers: (init?.headers ?? {}) as Readonly<Record<string, string>>,
      body: init?.body,
    });
    if (world.failConnect) {
      return Promise.reject(new Error('假网络故障'));
    }
    const response = {
      ok: world.responseStatus >= 200 && world.responseStatus < 300,
      status: world.responseStatus,
      text: (): Promise<string> =>
        Promise.resolve(world.rawText ?? JSON.stringify(world.responseBody)),
    };
    return Promise.resolve(response as Response);
  };
  return {
    getSettings: () => Promise.resolve({ values: world.values }),
    patchSettings: (values) => {
      Object.assign(world.values, values);
      return Promise.resolve(null);
    },
    secretSet: (request: ButlerSecretSetRequest): Promise<ButlerSecretSetResult> => {
      world.secrets.set(request.secretRef, {
        plaintext: request.plaintext,
        providerType: request.providerType,
      });
      return Promise.resolve({
        ok: true,
        state: 'available',
        maskedTail: maskedTail(request.plaintext),
        updatedAt: 1,
      });
    },
    secretStatus: (request: ButlerSecretRefRequest): Promise<ButlerSecretStatus> => {
      const record = world.secrets.get(request.secretRef);
      if (record === undefined) {
        return Promise.resolve({ state: 'unconfigured', maskedTail: null, updatedAt: null });
      }
      return Promise.resolve({
        state: 'available',
        maskedTail: maskedTail(record.plaintext),
        updatedAt: 1,
      });
    },
    secretClear: (request: ButlerSecretRefRequest): Promise<ButlerSecretClearResult> => {
      world.secrets.delete(request.secretRef);
      return Promise.resolve({ ok: true, state: 'unconfigured' });
    },
    secretReveal: (request: ButlerSecretRefRequest): Promise<ButlerSecretRevealResult> => {
      const record = world.secrets.get(request.secretRef);
      if (record === undefined) {
        return Promise.resolve({ ok: false, state: 'unconfigured' });
      }
      return Promise.resolve({
        ok: true,
        plaintext: record.plaintext,
        providerType: record.providerType === 'anthropic' ? 'anthropic' : 'openai-compatible',
      });
    },
    fetch: fetchImpl,
  };
}

function seedService(world: FakeWorld, overrides?: Partial<ModelService>): ModelService {
  const service: ModelService = {
    id: 'deepseek',
    name: 'DeepSeek',
    type: 'openai-compatible',
    baseUrl: 'https://api.deepseek.com/v1',
    models: ['deepseek-chat'],
    secretRef: 2,
    enabled: true,
    ...overrides,
  };
  world.values[MODEL_SERVICES_SETTING_KEY] = serializeModelServices([service]);
  return service;
}

async function asView(promise: Promise<unknown>): Promise<ModelServicesView> {
  return (await promise) as ModelServicesView;
}

function firstRequest(world: FakeWorld): RecordedRequest {
  const request = world.requests[0];
  if (request === undefined) {
    throw new Error('一条请求都没发');
  }
  return request;
}

describe('testModelService', () => {
  it('成功时取回模型列表，只发一次 GET，不带任何提示词', async () => {
    const world = createWorld();
    const deps = createDeps(world);
    const result = await testModelService(
      { type: 'anthropic', baseUrl: 'https://api.anthropic.com', apiKey: 'sk-ant' },
      deps.fetch,
    );
    expect(result).toEqual({ ok: true, models: ['deepseek-chat', 'deepseek-reasoner'] });
    expect(world.requests).toHaveLength(1);
    const request = firstRequest(world);
    expect(request.method).toBe('GET');
    expect(request.url).toBe('https://api.anthropic.com/v1/models?limit=100');
    expect(request.headers).toEqual({ 'x-api-key': 'sk-ant', 'anthropic-version': '2023-06-01' });
    expect(request.body).toBeUndefined();
  });

  it('OpenAI 兼容用 Bearer 头，地址统一到 /models', async () => {
    const world = createWorld();
    const deps = createDeps(world);
    const result = await testModelService(
      { type: 'openai-compatible', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-one' },
      deps.fetch,
    );
    expect(result).toEqual({ ok: true, models: ['deepseek-chat', 'deepseek-reasoner'] });
    const request = firstRequest(world);
    expect(request.url).toBe('https://api.deepseek.com/v1/models');
    expect(request.headers).toEqual({ Authorization: 'Bearer sk-one' });
    expect(request.body).toBeUndefined();
  });

  it('401 给人话，不回显服务商原文', async () => {
    const world = createWorld();
    world.responseStatus = 401;
    const deps = createDeps(world);
    const result = await testModelService(
      { type: 'anthropic', baseUrl: 'https://api.anthropic.com', apiKey: 'bad' },
      deps.fetch,
    );
    expect(result).toEqual({ ok: false, reason: '密钥不对或没有权限，去服务商那边核对密钥' });
  });

  it('连不上给连接指导', async () => {
    const world = createWorld();
    world.failConnect = true;
    const deps = createDeps(world);
    const result = await testModelService(
      { type: 'anthropic', baseUrl: 'https://127.0.0.1:9', apiKey: 'k' },
      deps.fetch,
    );
    expect(result).toEqual({ ok: false, reason: '连不上这个地址：检查网络和地址' });
  });

  it('返回的不是 JSON 时说明原因，不回显服务商原文', async () => {
    const world = createWorld();
    world.rawText = '<html>服务商的错误页</html>';
    const deps = createDeps(world);
    const result = await testModelService(
      { type: 'anthropic', baseUrl: 'https://api.anthropic.com', apiKey: 'k' },
      deps.fetch,
    );
    expect(result).toEqual({ ok: false, reason: '服务商返回的内容不对，没取到模型列表' });
    expect(JSON.stringify(result)).not.toContain('服务商的错误页');
  });
});

describe('handleModelServicesCommand', () => {
  it('list 回清单、每条的密钥状态和两处选用', async () => {
    const world = createWorld();
    seedService(world);
    world.secrets.set(2, { plaintext: 'sk-abc1234', providerType: 'openai-compatible' });
    world.values[BUTLER_MODEL_SETTING_KEY] = 'deepseek/deepseek-chat';
    world.values[FENG_MODEL_SETTING_KEY] = '';
    const deps = createDeps(world);
    const view = await asView(handleModelServicesCommand({ op: 'list' }, deps));
    expect(view.services).toHaveLength(1);
    expect(view.problems).toEqual([]);
    expect(view.keys['deepseek']).toEqual({ state: 'available', maskedTail: '••••1234' });
    expect(view.butlerModel).toBe('deepseek/deepseek-chat');
    expect(view.fengModel).toBe('');
  });

  it('list 把坏条目说清楚，不让一条坏数据拖垮整页', async () => {
    const world = createWorld();
    world.values[MODEL_SERVICES_SETTING_KEY] = JSON.stringify([
      {
        id: 'bad id!',
        type: 'anthropic',
        baseUrl: 'https://api.anthropic.com',
        secretRef: 1,
        models: [],
        enabled: true,
      },
    ]);
    const deps = createDeps(world);
    const view = await asView(handleModelServicesCommand({ op: 'list' }, deps));
    expect(view.services).toEqual([]);
    expect(view.problems.join('')).toContain('编号');
  });

  it('新建分到新编号和密钥编号', async () => {
    const world = createWorld();
    seedService(world);
    const deps = createDeps(world);
    const view = await asView(
      handleModelServicesCommand(
        {
          op: 'save',
          service: {
            name: 'SiliconFlow',
            type: 'openai-compatible',
            baseUrl: 'https://api.siliconflow.cn/v1/',
            models: ['Qwen/Qwen2.5-7B-Instruct'],
            enabled: true,
          },
        },
        deps,
      ),
    );
    expect(view.services.map((service) => [service.id, service.secretRef])).toEqual([
      ['deepseek', 2],
      ['siliconflow', 3],
    ]);
    const stored = JSON.parse(String(world.values[MODEL_SERVICES_SETTING_KEY])) as ModelService[];
    expect(stored[1]?.baseUrl).toBe('https://api.siliconflow.cn/v1');
  });

  it('改一条时编号和密钥编号都不变，资料照输入更新', async () => {
    const world = createWorld();
    seedService(world);
    const deps = createDeps(world);
    const view = await asView(
      handleModelServicesCommand(
        {
          op: 'save',
          service: {
            id: 'deepseek',
            name: '深度求索',
            type: 'openai-compatible',
            baseUrl: 'https://api.deepseek.com/v1',
            models: ['deepseek-chat', 'deepseek-reasoner'],
            enabled: false,
          },
        },
        deps,
      ),
    );
    expect(view.services).toEqual([
      {
        id: 'deepseek',
        name: '深度求索',
        type: 'openai-compatible',
        baseUrl: 'https://api.deepseek.com/v1',
        models: ['deepseek-chat', 'deepseek-reasoner'],
        secretRef: 2,
        enabled: false,
      },
    ]);
  });

  it('坏数据被拒：地址不对时不写回任何东西', async () => {
    const world = createWorld();
    const original = seedService(world);
    const deps = createDeps(world);
    await expect(
      handleModelServicesCommand(
        {
          op: 'save',
          service: {
            name: '坏地址',
            type: 'openai-compatible',
            baseUrl: 'ftp://nope',
            models: [],
            enabled: true,
          },
        },
        deps,
      ),
    ).rejects.toThrow('地址要以 http:// 或 https:// 开头');
    expect(world.values[MODEL_SERVICES_SETTING_KEY]).toBe(serializeModelServices([original]));
  });

  it('坏数据被拒：类型不认识、改的条目不存在', async () => {
    const world = createWorld();
    seedService(world);
    const deps = createDeps(world);
    await expect(
      handleModelServicesCommand(
        {
          op: 'save',
          service: {
            name: 'X',
            type: 'gemini',
            baseUrl: 'https://x.com',
            models: [],
            enabled: true,
          },
        },
        deps,
      ),
    ).rejects.toThrow('类型');
    await expect(
      handleModelServicesCommand(
        {
          op: 'save',
          service: {
            id: 'nope',
            name: 'Y',
            type: 'anthropic',
            baseUrl: 'https://x.com',
            models: [],
            enabled: true,
          },
        },
        deps,
      ),
    ).rejects.toThrow('找不到这条服务');
  });

  it('删除时先清密钥，再清掉指着它的选用', async () => {
    const world = createWorld();
    seedService(world);
    const deps = createDeps(world);
    await handleModelServicesCommand({ op: 'setKey', id: 'deepseek', apiKey: 'sk-del' }, deps);
    world.values[BUTLER_MODEL_SETTING_KEY] = 'deepseek/deepseek-chat';
    world.values[FENG_MODEL_SETTING_KEY] = 'other/gpt';
    const view = await asView(handleModelServicesCommand({ op: 'remove', id: 'deepseek' }, deps));
    expect(view.services).toEqual([]);
    expect(view.keys).toEqual({});
    expect(world.secrets.has(2)).toBe(false);
    expect(world.values[BUTLER_MODEL_SETTING_KEY]).toBe('');
    expect(world.values[FENG_MODEL_SETTING_KEY]).toBe('other/gpt');
  });

  it('setKey 只回状态与掩码，明文不回给界面', async () => {
    const world = createWorld();
    seedService(world);
    const deps = createDeps(world);
    const result = (await handleModelServicesCommand(
      { op: 'setKey', id: 'deepseek', apiKey: 'sk-secret-1234' },
      deps,
    )) as ModelServiceKeyStatus;
    expect(result).toEqual({ state: 'available', maskedTail: '••••1234' });
    expect(JSON.stringify(result)).not.toContain('sk-secret-1234');
    expect(Object.keys(result).sort()).toEqual(['maskedTail', 'state']);
    expect(world.secrets.get(2)?.plaintext).toBe('sk-secret-1234');
    await expect(
      handleModelServicesCommand({ op: 'setKey', id: 'deepseek', apiKey: '   ' }, deps),
    ).rejects.toThrow('密钥');
  });

  it('clearKey 清掉密钥，视图显示未配置', async () => {
    const world = createWorld();
    seedService(world);
    const deps = createDeps(world);
    await handleModelServicesCommand({ op: 'setKey', id: 'deepseek', apiKey: 'sk-gone' }, deps);
    const view = await asView(handleModelServicesCommand({ op: 'clearKey', id: 'deepseek' }, deps));
    expect(world.secrets.has(2)).toBe(false);
    expect(view.keys['deepseek']).toEqual({ state: 'unconfigured', maskedTail: null });
  });

  it('test 在主进程取明文测连通；整条路只发一次 GET 模型列表，不带提示词', async () => {
    const world = createWorld();
    seedService(world);
    const deps = createDeps(world);
    await handleModelServicesCommand({ op: 'setKey', id: 'deepseek', apiKey: 'sk-live' }, deps);
    await handleModelServicesCommand(
      { op: 'choose', target: 'butler', choice: 'deepseek/deepseek-chat' },
      deps,
    );
    const result = (await handleModelServicesCommand({ op: 'test', id: 'deepseek' }, deps)) as
      | { readonly ok: true; readonly models: readonly string[] }
      | { readonly ok: false; readonly reason: string };
    expect(result).toEqual({ ok: true, models: ['deepseek-chat', 'deepseek-reasoner'] });
    expect(world.requests).toHaveLength(1);
    const request = firstRequest(world);
    expect(request.method).toBe('GET');
    expect(request.url).toBe('https://api.deepseek.com/v1/models');
    expect(request.body).toBeUndefined();
    expect(Object.keys(request.headers)).toEqual(['Authorization']);
    expect(world.values[BUTLER_MODEL_SETTING_KEY]).toBe('deepseek/deepseek-chat');
  });

  it('test 没存密钥时直接说明原因，不发请求', async () => {
    const world = createWorld();
    seedService(world);
    const deps = createDeps(world);
    const result = (await handleModelServicesCommand({ op: 'test', id: 'deepseek' }, deps)) as {
      readonly ok: false;
      readonly reason: string;
    };
    expect(result.ok).toBe(false);
    expect(result.reason).toContain('还没存');
    expect(world.requests).toHaveLength(0);
  });

  it('test 401 给人话', async () => {
    const world = createWorld();
    seedService(world);
    world.responseStatus = 401;
    const deps = createDeps(world);
    await handleModelServicesCommand({ op: 'setKey', id: 'deepseek', apiKey: 'sk-bad' }, deps);
    const result = (await handleModelServicesCommand({ op: 'test', id: 'deepseek' }, deps)) as {
      readonly ok: false;
      readonly reason: string;
    };
    expect(result).toEqual({ ok: false, reason: '密钥不对或没有权限，去服务商那边核对密钥' });
  });

  it('choose 认得出清单里启用的模型，认不出就拒绝', async () => {
    const world = createWorld();
    seedService(world);
    const deps = createDeps(world);
    await expect(
      handleModelServicesCommand(
        { op: 'choose', target: 'butler', choice: 'deepseek/missing-model' },
        deps,
      ),
    ).rejects.toThrow('认不出来');
    await expect(
      handleModelServicesCommand({ op: 'choose', target: 'chat', choice: '' }, deps),
    ).rejects.toThrow('选用目标');
    const view = await asView(
      handleModelServicesCommand(
        { op: 'choose', target: 'butler', choice: 'deepseek/deepseek-chat' },
        deps,
      ),
    );
    expect(view.butlerModel).toBe('deepseek/deepseek-chat');
    const feng = await asView(
      handleModelServicesCommand({ op: 'choose', target: 'feng', choice: '' }, deps),
    );
    expect(feng.fengModel).toBe('');
  });

  it('choose 对已停用的服务也拒绝', async () => {
    const world = createWorld();
    seedService(world, { enabled: false });
    const deps = createDeps(world);
    await expect(
      handleModelServicesCommand(
        { op: 'choose', target: 'feng', choice: 'deepseek/deepseek-chat' },
        deps,
      ),
    ).rejects.toThrow('认不出来');
  });

  it('知识问答按意思找只收 OpenAI 兼容服务里的模型', async () => {
    const world = createWorld();
    seedService(world);
    const deps = createDeps(world);
    const view = await asView(
      handleModelServicesCommand(
        { op: 'choose', target: 'knowledge', choice: 'deepseek/deepseek-chat' },
        deps,
      ),
    );
    expect(view.knowledgeModel).toBe('deepseek/deepseek-chat');

    const anthropic = createWorld();
    seedService(anthropic, {
      id: 'claude',
      type: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      models: ['claude-sonnet-5-5'],
    });
    await expect(
      handleModelServicesCommand(
        { op: 'choose', target: 'knowledge', choice: 'claude/claude-sonnet-5-5' },
        createDeps(anthropic),
      ),
    ).rejects.toThrow('Anthropic 没有算向量的接口');
  });

  it('不认识的操作、坏格式和找不到的服务都被拒', async () => {
    const world = createWorld();
    seedService(world);
    const deps = createDeps(world);
    await expect(handleModelServicesCommand({ op: 'bogus' }, deps)).rejects.toThrow('不认识');
    await expect(handleModelServicesCommand('not-an-object', deps)).rejects.toThrow('格式不对');
    await expect(handleModelServicesCommand({ op: 'remove', id: 'nope' }, deps)).rejects.toThrow(
      '找不到这条服务',
    );
  });
});
