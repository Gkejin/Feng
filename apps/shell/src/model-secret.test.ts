import { describe, expect, it } from 'vitest';
import {
  FENG_MODEL_LAUNCH_PATH,
  MODEL_SERVICES_SETTING_KEY,
  serializeModelServices,
  type ButlerSecretSetRequest,
  type ButlerSecretSetResult,
  type ModelService,
} from '@feng/contracts';
import {
  handleModelSecretCommand,
  syncFengModelLaunch,
  testModelService,
  type ModelSecretDeps,
} from './model-secret';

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

function makeFetch(world: FakeWorld): typeof fetch {
  return (input, init) => {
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
}

function createDeps(world: FakeWorld): ModelSecretDeps {
  const maskedTail = (plaintext: string): string =>
    plaintext.length <= 4 ? '••••' : `••••${plaintext.slice(-4)}`;
  return {
    getSettings: () => Promise.resolve({ values: world.values }),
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
    const result = await testModelService(
      { type: 'anthropic', baseUrl: 'https://api.anthropic.com', apiKey: 'sk-ant' },
      makeFetch(world),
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
    const result = await testModelService(
      { type: 'openai-compatible', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-one' },
      makeFetch(world),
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
    const result = await testModelService(
      { type: 'anthropic', baseUrl: 'https://api.anthropic.com', apiKey: 'bad' },
      makeFetch(world),
    );
    expect(result).toEqual({ ok: false, reason: '密钥不对或没有权限，去服务商那边核对密钥' });
  });

  it('连不上给连接指导', async () => {
    const world = createWorld();
    world.failConnect = true;
    const result = await testModelService(
      { type: 'anthropic', baseUrl: 'https://127.0.0.1:9', apiKey: 'k' },
      makeFetch(world),
    );
    expect(result).toEqual({ ok: false, reason: '连不上这个地址：检查网络和地址' });
  });

  it('返回的不是 JSON 时说明原因，不回显服务商原文', async () => {
    const world = createWorld();
    world.rawText = '<html>服务商的错误页</html>';
    const result = await testModelService(
      { type: 'anthropic', baseUrl: 'https://api.anthropic.com', apiKey: 'k' },
      makeFetch(world),
    );
    expect(result).toEqual({ ok: false, reason: '服务商返回的内容不对，没取到模型列表' });
    expect(JSON.stringify(result)).not.toContain('服务商的错误页');
  });
});

describe('handleModelSecretCommand', () => {
  it('setKey 只回状态与掩码，明文不回给界面', async () => {
    const world = createWorld();
    seedService(world);
    const deps = createDeps(world);
    const result = await handleModelSecretCommand(
      { op: 'setKey', id: 'deepseek', apiKey: 'sk-secret-1234' },
      deps,
    );
    expect(result).toEqual({ state: 'available', maskedTail: '••••1234' });
    expect(JSON.stringify(result)).not.toContain('sk-secret-1234');
    expect(Object.keys(result).sort()).toEqual(['maskedTail', 'state']);
    expect(world.secrets.get(2)?.plaintext).toBe('sk-secret-1234');
    await expect(
      handleModelSecretCommand({ op: 'setKey', id: 'deepseek', apiKey: '   ' }, deps),
    ).rejects.toThrow('密钥');
  });

  it('坏格式、别的 op 和找不到的服务都拒绝', async () => {
    const world = createWorld();
    seedService(world);
    const deps = createDeps(world);
    await expect(handleModelSecretCommand('not-an-object', deps)).rejects.toThrow('格式不对');
    await expect(handleModelSecretCommand({ op: 'list' }, deps)).rejects.toThrow('不认识');
    await expect(
      handleModelSecretCommand({ op: 'setKey', id: 'nope', apiKey: 'k' }, deps),
    ).rejects.toThrow('找不到这条服务');
  });
});

const KEY = ['sk', 'test', 'y'.repeat(20)].join('-');
const SERVICE: ModelService = {
  id: 'anthropic',
  name: 'Anthropic',
  type: 'anthropic',
  baseUrl: 'https://api.anthropic.com',
  models: ['claude-sonnet-5-5'],
  secretRef: 3,
  enabled: true,
};

function launchHarness(values: Record<string, unknown>, revealOk = true, status = 200) {
  const calls: { url: string; method: string; body: string | undefined }[] = [];
  const deps = {
    getSettings: () => Promise.resolve({ values }),
    secretReveal: () =>
      Promise.resolve(
        revealOk
          ? ({ ok: true, plaintext: KEY, providerType: 'anthropic' } as const)
          : ({ ok: false, state: 'unconfigured' } as const),
      ),
    fetch: ((url: string, init: RequestInit) => {
      calls.push({
        url,
        method: String(init.method),
        body: typeof init.body === 'string' ? init.body : undefined,
      });
      return Promise.resolve(new Response('{}', { status }));
    }) as unknown as typeof fetch,
    port: 4321,
    token: 't'.repeat(64),
  };
  return { deps, calls };
}

describe('把风成员选的模型推给基座', () => {
  it('选了能用的模型：PUT 一份带密钥的启动配置', async () => {
    const { deps, calls } = launchHarness({
      'models.services': serializeModelServices([SERVICE]),
      'feng.model': 'anthropic/claude-sonnet-5-5',
    });
    expect(await syncFengModelLaunch(deps)).toBe('set');
    expect(calls).toHaveLength(2);
    const feng = calls.find((call) => call.url.endsWith('?role=feng'));
    expect(feng?.url).toBe(`http://127.0.0.1:4321${FENG_MODEL_LAUNCH_PATH}?role=feng`);
    expect(feng?.method).toBe('PUT');
    expect(JSON.parse(feng?.body ?? '{}')).toEqual({
      api: 'anthropic-messages',
      baseUrl: 'https://api.anthropic.com',
      model: 'claude-sonnet-5-5',
      apiKey: KEY,
    });
    expect(calls.find((call) => call.url.endsWith('?role=butler'))?.method).toBe('DELETE');
  });

  it('免密服务（secretRef 0）不取密钥，把空密钥推给基座', async () => {
    let revealCalled = false;
    const calls: { url: string; method: string; body: string | undefined }[] = [];
    const deps = {
      getSettings: () =>
        Promise.resolve({
          values: {
            'models.services': serializeModelServices([
              {
                ...SERVICE,
                id: 'ollama',
                type: 'openai-compatible',
                baseUrl: 'http://127.0.0.1:11434/v1',
                models: ['llama3'],
                secretRef: 0,
              },
            ]),
            'feng.model': 'ollama/llama3',
          },
        }),
      secretReveal: () => {
        revealCalled = true;
        return Promise.resolve({ ok: false, state: 'unconfigured' } as const);
      },
      fetch: ((url: string, init: RequestInit) => {
        calls.push({
          url,
          method: String(init.method),
          body: typeof init.body === 'string' ? init.body : undefined,
        });
        return Promise.resolve(new Response('{}', { status: 200 }));
      }) as unknown as typeof fetch,
      port: 4321,
      token: 't'.repeat(64),
    };
    expect(await syncFengModelLaunch(deps)).toBe('set');
    expect(revealCalled).toBe(false);
    const feng = calls.find((call) => call.url.endsWith('?role=feng'));
    expect(JSON.parse(feng?.body ?? '{}')).toEqual({
      api: 'openai-completions',
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'llama3',
      apiKey: '',
    });
  });

  it('管家选了自己的模型：管家那一位单独推一份', async () => {
    const { deps, calls } = launchHarness({
      'models.services': serializeModelServices([
        { ...SERVICE, models: ['claude-sonnet-5-5', 'claude-haiku-5-5'] },
      ]),
      'feng.model': 'anthropic/claude-sonnet-5-5',
      'butler.model': 'anthropic/claude-haiku-5-5',
    });
    expect(await syncFengModelLaunch(deps)).toBe('set');
    const butler = calls.find((call) => call.url.endsWith('?role=butler'));
    expect(butler?.method).toBe('PUT');
    expect(JSON.parse(butler?.body ?? '{}')).toMatchObject({ model: 'claude-haiku-5-5' });
  });

  it('没选、服务关了或密钥解不开：DELETE 清掉，风走默认', async () => {
    const none = launchHarness({
      'models.services': serializeModelServices([SERVICE]),
      'feng.model': '',
    });
    expect(await syncFengModelLaunch(none.deps)).toBe('cleared');
    expect(none.calls[0]?.method).toBe('DELETE');

    const off = launchHarness({
      'models.services': serializeModelServices([{ ...SERVICE, enabled: false }]),
      'feng.model': 'anthropic/claude-sonnet-5-5',
    });
    expect(await syncFengModelLaunch(off.deps)).toBe('cleared');

    const noKey = launchHarness(
      {
        'models.services': serializeModelServices([SERVICE]),
        'feng.model': 'anthropic/claude-sonnet-5-5',
      },
      false,
    );
    expect(await syncFengModelLaunch(noKey.deps)).toBe('cleared');
    expect(noKey.calls[0]?.body).toBeUndefined();
  });

  it('基座没收下只回 failed，不抛错', async () => {
    const { deps } = launchHarness(
      {
        'models.services': serializeModelServices([SERVICE]),
        'feng.model': 'anthropic/claude-sonnet-5-5',
      },
      true,
      500,
    );
    expect(await syncFengModelLaunch(deps)).toBe('failed');
  });
});
