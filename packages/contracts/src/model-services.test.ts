import { describe, expect, it } from 'vitest';
import {
  FENG_MODEL_ENV,
  modelIdsFrom,
  modelListFailure,
  modelListRequest,
  newServiceId,
  nextSecretRef,
  parseModelChoice,
  parseModelServices,
  resolveModelChoice,
  serializeModelServices,
  type ModelService,
} from './model-services';

const ANTHROPIC: ModelService = {
  id: 'anthropic',
  name: 'Anthropic',
  type: 'anthropic',
  baseUrl: 'https://api.anthropic.com',
  models: ['claude-sonnet-5-5'],
  secretRef: 1,
  enabled: true,
};

describe('模型服务清单', () => {
  it('读回写出去的清单，地址去掉结尾斜杠和 Anthropic 的 /v1', () => {
    const raw = serializeModelServices([
      { ...ANTHROPIC, baseUrl: 'https://api.anthropic.com/v1/' },
    ]);
    const { services, problems } = parseModelServices(raw);
    expect(problems).toEqual([]);
    expect(services[0]?.baseUrl).toBe('https://api.anthropic.com');
  });

  it('坏条目跳过并说明原因，好条目照留', () => {
    const { services, problems } = parseModelServices([
      ANTHROPIC,
      { ...ANTHROPIC, id: 'Bad Id' },
      { ...ANTHROPIC, id: 'x', type: 'gemini' },
      { ...ANTHROPIC, id: 'y', baseUrl: 'ftp://a' },
      { ...ANTHROPIC, id: 'z', secretRef: -1 },
      { ...ANTHROPIC, secretRef: 9 },
      'oops',
    ]);
    expect(services.map((item) => item.id)).toEqual(['anthropic']);
    expect(problems).toHaveLength(6);
  });

  it('免密服务 secretRef 0 照常放行，不参与重复编号校验', () => {
    const { services, problems } = parseModelServices([
      { ...ANTHROPIC, id: 'local', secretRef: 0 },
      { ...ANTHROPIC, id: 'lan', secretRef: 0 },
      { ...ANTHROPIC, id: 'cloud', secretRef: 9 },
      { ...ANTHROPIC, id: 'dupe', secretRef: 9 },
    ]);
    expect(problems).toEqual(['第 4 条服务和前面的服务重复，已跳过']);
    expect(services.map((item) => item.id)).toEqual(['local', 'lan', 'cloud']);
    expect(services.map((item) => item.secretRef)).toEqual([0, 0, 9]);
  });

  it('空文本、坏 JSON、不是列表都当空清单', () => {
    expect(parseModelServices('').services).toEqual([]);
    expect(parseModelServices('{').problems[0]).toContain('不是有效的 JSON');
    expect(parseModelServices({}).problems[0]).toContain('不是列表');
    expect(parseModelServices(undefined)).toEqual({ services: [], problems: [] });
  });

  it('新编号避开已有的，密钥编号比已有的都大', () => {
    expect(newServiceId('My Anthropic!', [])).toBe('my-anthropic');
    expect(newServiceId('My Anthropic', ['my-anthropic'])).toBe('my-anthropic-2');
    expect(newServiceId('中文名', [])).toBe('service');
    expect(nextSecretRef([ANTHROPIC, { ...ANTHROPIC, id: 'b', secretRef: 4 }])).toBe(5);
    expect(nextSecretRef([])).toBe(1);
  });
});

describe('选用模型', () => {
  it('「服务编号/模型名」拆得开，模型名里的斜杠保留', () => {
    expect(parseModelChoice('anthropic/claude-sonnet-5-5')).toEqual({
      serviceId: 'anthropic',
      model: 'claude-sonnet-5-5',
    });
    expect(parseModelChoice('router/group/group')).toEqual({
      serviceId: 'router',
      model: 'group/group',
    });
    expect(parseModelChoice('')).toBeNull();
    expect(parseModelChoice('/x')).toBeNull();
  });

  it('服务关了、没了或模型不在清单里，都退回默认', () => {
    expect(resolveModelChoice([ANTHROPIC], 'anthropic/claude-sonnet-5-5')?.model).toBe(
      'claude-sonnet-5-5',
    );
    expect(
      resolveModelChoice([{ ...ANTHROPIC, enabled: false }], 'anthropic/claude-sonnet-5-5'),
    ).toBeNull();
    expect(resolveModelChoice([ANTHROPIC], 'other/claude-sonnet-5-5')).toBeNull();
    expect(resolveModelChoice([ANTHROPIC], 'anthropic/unknown')).toBeNull();
  });
});

describe('测连通只列模型', () => {
  it('两家的地址和请求头', () => {
    expect(modelListRequest('anthropic', 'https://api.anthropic.com/v1', 'k')).toEqual({
      url: 'https://api.anthropic.com/v1/models?limit=100',
      headers: { 'x-api-key': 'k', 'anthropic-version': '2023-06-01' },
    });
    expect(modelListRequest('openai-compatible', 'https://api.example.com/v1/', 'k')).toEqual({
      url: 'https://api.example.com/v1/models',
      headers: { Authorization: 'Bearer k' },
    });
  });

  it('取模型名去重，形状不对给空', () => {
    expect(modelIdsFrom({ data: [{ id: 'a' }, { id: 'a' }, { id: 'b' }, {}] })).toEqual(['a', 'b']);
    expect(modelIdsFrom({ models: [] })).toEqual([]);
  });

  it('失败按状态码给人话，不回显服务商原文', () => {
    expect(modelListFailure(401)).toContain('密钥不对');
    expect(modelListFailure(404)).toContain('地址不对');
    expect(modelListFailure(429)).toContain('限流');
    expect(modelListFailure(503)).toContain('服务商那边出错');
    expect(modelListFailure(418)).toContain('418');
  });
});

describe('按意思找算向量', () => {
  it('请求发到 /embeddings，结果按 index 排回原顺序，条数或格式不对给 null', async () => {
    const { embeddingRequest, embeddingsFrom, embeddingFailure } = await import('./model-services');
    const request = embeddingRequest('https://api.siliconflow.cn/v1/', 'k', 'BAAI/bge-m3', [
      '甲',
      '乙',
    ]);
    expect(request.url).toBe('https://api.siliconflow.cn/v1/embeddings');
    expect(request.headers['Authorization']).toBe('Bearer k');
    expect(JSON.parse(request.body)).toEqual({
      model: 'BAAI/bge-m3',
      input: ['甲', '乙'],
      encoding_format: 'float',
    });
    const body = {
      data: [
        { index: 1, embedding: [0, 1] },
        { index: 0, embedding: [1, 0] },
      ],
    };
    expect(embeddingsFrom(body, 2)).toEqual([
      [1, 0],
      [0, 1],
    ]);
    expect(embeddingsFrom(body, 3)).toBeNull();
    expect(embeddingsFrom({ data: [{ index: 0, embedding: ['x'] }] }, 1)).toBeNull();
    expect(embeddingFailure(404)).toContain('不能用来按意思找');
    expect(embeddingFailure(400)).not.toContain('向量');
    expect(embeddingFailure(401)).toContain('密钥不对');
  });
});

describe('风成员改用自己接入的模型', () => {
  it('两类服务对上两种接口，地址规整，环境变量四项齐全', async () => {
    const { fengModelLaunchOf, fengModelEnv, parseFengModelLaunch } =
      await import('./model-services');
    const launch = fengModelLaunchOf(
      { ...ANTHROPIC, baseUrl: 'https://api.anthropic.com/v1/' },
      'claude-sonnet-5-5',
      'k',
    );
    expect(launch).toEqual({
      api: 'anthropic-messages',
      baseUrl: 'https://api.anthropic.com',
      model: 'claude-sonnet-5-5',
      apiKey: 'k',
    });
    expect(Object.keys(fengModelEnv(launch))).toEqual([
      'FENG_MODEL_API',
      'FENG_MODEL_BASE_URL',
      'FENG_MODEL_ID',
      'FENG_MODEL_API_KEY',
    ]);
    expect(fengModelEnv(null)).toEqual({});
    expect(parseFengModelLaunch({ ...launch, api: 'grpc' })).toBeNull();
    expect(parseFengModelLaunch({ ...launch, apiKey: ' ' })).toBeNull();
    expect(parseFengModelLaunch(launch)).toEqual(launch);

    // secretRef 0 的免密服务推来的空密钥是有效配置，环境变量会给子进程但值为空。
    const keyless = parseFengModelLaunch({ ...launch, apiKey: '' });
    expect(keyless).toEqual({ ...launch, apiKey: '' });
    expect(fengModelEnv(keyless)[FENG_MODEL_ENV.apiKey]).toBe('');
    expect(parseFengModelLaunch({ ...launch, apiKey: undefined })).toBeNull();
    expect(parseFengModelLaunch({ ...launch, apiKey: 42 })).toBeNull();
  });
});
