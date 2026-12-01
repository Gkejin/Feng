/**
 * 「模型服务」插件后端：只搬外壳里不依赖 Electron 的纯逻辑。
 * 设置与密钥能力从 ctx / resources 取；明文只在密钥服务与本机请求里经手，
 * 不回界面、不写进设置、不进日志。本轮不注册任何命令事件，只 provide 一个服务对象。
 */
import {
  BUTLER_MODEL_SETTING_KEY,
  BUTLER_SECRET_SERVICE,
  FENG_MODEL_SETTING_KEY,
  KNOWLEDGE_EMBEDDING_SETTING_KEY,
  MODEL_SERVICES_SETTING_KEY,
  maskSecret,
  modelIdsFrom,
  modelListFailure,
  modelListRequest,
  newServiceId,
  nextSecretRef,
  parseModelChoice,
  parseModelServices,
  resolveModelChoice,
  serializeModelServices,
} from '@feng/contracts';

const TEST_TIMEOUT_MS = 15_000;

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textOf(values, key) {
  const value = values[key];
  return typeof value === 'string' ? value : '';
}

function readServices(values) {
  return parseModelServices(values[MODEL_SERVICES_SETTING_KEY]).services;
}

function choiceTargetsService(value, serviceId) {
  const parsed = parseModelChoice(value);
  return parsed !== null && parsed.serviceId === serviceId;
}

function requireService(values, id) {
  if (typeof id !== 'string' || id === '') {
    throw new Error('服务编号不合法');
  }
  const service = readServices(values).find((item) => item.id === id);
  if (service === undefined) {
    throw new Error('找不到这条服务，可能已被删除');
  }
  return service;
}

/** 掩码只留末 4 位；短密钥整段盖住。 */
function tailOf(plaintext) {
  return maskSecret(plaintext).slice(-4);
}

function createDeps(ctx, resources) {
  let settings = null;
  try {
    settings = ctx['settings:service'];
  } catch {
    settings = null;
  }
  // 单元测试可经 resources 注入假设置服务；真实运行走基座提供的 settings:service。
  const settingsService = isRecord(resources?.settingsService) ? resources.settingsService : settings;

  let butlerSecrets = null;
  try {
    butlerSecrets = ctx[BUTLER_SECRET_SERVICE];
  } catch {
    butlerSecrets = null;
  }
  const secretService = isRecord(resources?.secretService)
    ? resources.secretService
    : isRecord(resources?.butlerSecretService)
      ? resources.butlerSecretService
      : butlerSecrets;

  function secretCall(method) {
    if (!isRecord(secretService) || typeof secretService[method] !== 'function') {
      throw new Error('管家密钥服务不可用');
    }
    return (request) => secretService[method](request);
  }

  return {
    getSettings: async () => {
      if (!isRecord(settingsService) || typeof settingsService.all !== 'function') {
        throw new Error('设置服务不可用');
      }
      const view = await settingsService.all();
      return { values: isRecord(view) && isRecord(view.values) ? view.values : {} };
    },
    patchSettings: (values) => {
      if (!isRecord(settingsService) || typeof settingsService.setMany !== 'function') {
        throw new Error('设置服务不可用');
      }
      return settingsService.setMany(values);
    },
    secretSet: (request) => secretCall('set')(request),
    secretStatus: (request) => secretCall('status')(request),
    secretClear: (request) => secretCall('clear')(request),
    secretReveal: (request) => secretCall('reveal')(request),
    fetch: resources?.fetch ?? globalThis.fetch,
  };
}

/** 逐条查密钥状态，只取状态与掩码，不取明文。 */
async function buildView(deps) {
  const { values } = await deps.getSettings();
  const { services, problems } = parseModelServices(values[MODEL_SERVICES_SETTING_KEY]);
  const keys = {};
  for (const service of services) {
    const status = await deps.secretStatus({ secretRef: service.secretRef });
    keys[service.id] = { state: status.state, maskedTail: status.maskedTail };
  }
  return {
    services,
    problems,
    keys,
    butlerModel: textOf(values, BUTLER_MODEL_SETTING_KEY),
    fengModel: textOf(values, FENG_MODEL_SETTING_KEY),
    knowledgeModel: textOf(values, KNOWLEDGE_EMBEDDING_SETTING_KEY),
  };
}

/** 测连通只 GET 一次模型列表，不发提示词；返回的错误是人话，不回显服务商原文。 */
export function buildModelListRequest(type, baseUrl, apiKey) {
  return modelListRequest(type, baseUrl, apiKey);
}

export async function testModelService(service, fetchImpl) {
  const request = buildModelListRequest(service.type, service.baseUrl, service.apiKey);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TEST_TIMEOUT_MS);
  try {
    const response = await fetchImpl(request.url, {
      method: 'GET',
      headers: request.headers,
      signal: controller.signal,
    });
    if (!response.ok) {
      return { ok: false, reason: modelListFailure(response.status) };
    }
    let body = null;
    try {
      body = JSON.parse(await response.text());
    } catch {
      body = null;
    }
    if (body === null) {
      return { ok: false, reason: '服务商返回的内容不对，没取到模型列表' };
    }
    return { ok: true, models: modelIdsFrom(body) };
  } catch {
    return { ok: false, reason: '连不上这个地址：检查网络和地址' };
  } finally {
    clearTimeout(timer);
  }
}

async function saveService(deps, payload) {
  const input = payload['service'];
  if (!isRecord(input)) {
    throw new Error('服务资料格式不对');
  }
  const name = input['name'];
  const type = input['type'];
  const baseUrl = input['baseUrl'];
  const models = input['models'];
  const enabled = input['enabled'];
  if (typeof name !== 'string') throw new Error('服务名称要是文字');
  if (type !== 'anthropic' && type !== 'openai-compatible') {
    throw new Error('服务类型只能是 Anthropic 或 OpenAI 兼容');
  }
  if (typeof baseUrl !== 'string') throw new Error('服务地址要是文字');
  if (!Array.isArray(models) || !models.every((item) => typeof item === 'string')) {
    throw new Error('可选模型要是文字列表');
  }
  if (typeof enabled !== 'boolean') throw new Error('启用开关要是布尔值');

  const rawId = input['id'];
  const id = typeof rawId === 'string' && rawId !== '' ? rawId : null;
  const { values } = await deps.getSettings();
  const current = readServices(values);
  if (id !== null && !current.some((item) => item.id === id)) {
    throw new Error('找不到这条服务，可能已被删除');
  }
  const targetId = id ?? newServiceId(name, current.map((item) => item.id));
  const next =
    id === null
      ? [
          ...current,
          {
            id: targetId,
            name,
            type,
            baseUrl,
            models,
            // 密钥编号由后端分配：新建比已有的都大一，改的沿用原编号，界面传不了。
            secretRef: nextSecretRef(current),
            enabled,
          },
        ]
      : current.map((item) =>
          item.id === id ? { ...item, name, type, baseUrl, models, enabled } : item,
        );
  const parsed = parseModelServices(next);
  if (parsed.problems.length > 0) {
    throw new Error(parsed.problems.join('；'));
  }
  await deps.patchSettings({
    [MODEL_SERVICES_SETTING_KEY]: serializeModelServices(parsed.services),
  });
  return buildView(deps);
}

async function removeService(deps, payload) {
  const { values } = await deps.getSettings();
  const service = requireService(values, payload['id']);
  // 先清密钥再删清单：服务删了就没人再引用这个编号。
  await deps.secretClear({ secretRef: service.secretRef });
  const rest = readServices(values).filter((item) => item.id !== service.id);
  const patch = {
    [MODEL_SERVICES_SETTING_KEY]: serializeModelServices(rest),
  };
  if (choiceTargetsService(values[BUTLER_MODEL_SETTING_KEY], service.id)) {
    patch[BUTLER_MODEL_SETTING_KEY] = '';
  }
  if (choiceTargetsService(values[FENG_MODEL_SETTING_KEY], service.id)) {
    patch[FENG_MODEL_SETTING_KEY] = '';
  }
  await deps.patchSettings(patch);
  return buildView(deps);
}

async function setServiceKey(deps, payload) {
  const { values } = await deps.getSettings();
  const service = requireService(values, payload['id']);
  const apiKey = payload['apiKey'];
  if (typeof apiKey !== 'string' || apiKey.trim() === '') {
    throw new Error('密钥要是非空的文字');
  }
  // 明文只交给密钥服务；回给调用方的只有状态与掩码。
  const result = await deps.secretSet({
    secretRef: service.secretRef,
    plaintext: apiKey,
    providerType: service.type,
  });
  const maskedTail = typeof result.maskedTail === 'string' && result.maskedTail !== ''
    ? result.maskedTail
    : tailOf(apiKey);
  return { state: result.state, maskedTail };
}

async function clearServiceKey(deps, payload) {
  const { values } = await deps.getSettings();
  const service = requireService(values, payload['id']);
  await deps.secretClear({ secretRef: service.secretRef });
  return buildView(deps);
}

async function testService(deps, payload) {
  const { values } = await deps.getSettings();
  const service = requireService(values, payload['id']);
  const revealed = await deps.secretReveal({ secretRef: service.secretRef });
  if (!revealed.ok) {
    return {
      ok: false,
      reason:
        revealed.state === 'unconfigured'
          ? '还没存这个服务的密钥，先存好密钥再测'
          : '密钥解不开：可能换过系统或口令，重新存一次密钥再测',
    };
  }
  return testModelService(
    { type: service.type, baseUrl: service.baseUrl, apiKey: revealed.plaintext },
    deps.fetch,
  );
}

async function chooseModel(deps, payload) {
  const target = payload['target'];
  if (target !== 'butler' && target !== 'feng' && target !== 'knowledge') {
    throw new Error('选用目标只能是管家、风或知识问答');
  }
  const choice = payload['choice'];
  if (typeof choice !== 'string') {
    throw new Error('选用内容要是文字');
  }
  const { values } = await deps.getSettings();
  const resolved = choice === '' ? null : resolveModelChoice(readServices(values), choice);
  if (choice !== '' && resolved === null) {
    throw new Error('这个选用认不出来：要选清单里已启用服务的模型');
  }
  if (target === 'knowledge' && resolved !== null && resolved.service.type !== 'openai-compatible') {
    throw new Error('Anthropic 没有算向量的接口，按意思找要选 OpenAI 兼容服务里的嵌入模型');
  }
  const key =
    target === 'butler'
      ? BUTLER_MODEL_SETTING_KEY
      : target === 'feng'
        ? FENG_MODEL_SETTING_KEY
        : KNOWLEDGE_EMBEDDING_SETTING_KEY;
  await deps.patchSettings({ [key]: choice });
  return buildView(deps);
}

/** 同一个入口承接所有操作；每个 op 自己校验参数，坏数据一律拒绝并说明。 */
export function handleModelServicesCommand(payload, deps) {
  if (!isRecord(payload)) {
    return Promise.reject(new Error('模型服务命令格式不对'));
  }
  switch (payload['op']) {
    case 'list':
      return buildView(deps);
    case 'save':
      return saveService(deps, payload);
    case 'remove':
      return removeService(deps, payload);
    case 'setKey':
      return setServiceKey(deps, payload);
    case 'clearKey':
      return clearServiceKey(deps, payload);
    case 'test':
      return testService(deps, payload);
    case 'choose':
      return chooseModel(deps, payload);
    default:
      return Promise.reject(new Error('模型服务命令不认识这个操作'));
  }
}

export default function apply(ctx, resources) {
  const deps = createDeps(ctx, resources);
  const service = {
    handle: (payload) => handleModelServicesCommand(payload, deps),
    list: () => handleModelServicesCommand({ op: 'list' }, deps),
    save: (input) => {
      const payload = isRecord(input) && ('service' in input || 'op' in input)
        ? { op: 'save', ...input }
        : { op: 'save', service: input };
      return handleModelServicesCommand(payload, deps);
    },
    remove: (input) => {
      const payload = typeof input === 'string'
        ? { op: 'remove', id: input }
        : { op: 'remove', ...(isRecord(input) ? input : {}) };
      return handleModelServicesCommand(payload, deps);
    },
    setKey: (input, apiKey) => {
      const payload = typeof input === 'string'
        ? { op: 'setKey', id: input, apiKey }
        : { op: 'setKey', ...(isRecord(input) ? input : {}) };
      return handleModelServicesCommand(payload, deps);
    },
    clearKey: (input) => {
      const payload = typeof input === 'string'
        ? { op: 'clearKey', id: input }
        : { op: 'clearKey', ...(isRecord(input) ? input : {}) };
      return handleModelServicesCommand(payload, deps);
    },
    test: (input) => {
      const payload = typeof input === 'string'
        ? { op: 'test', id: input }
        : { op: 'test', ...(isRecord(input) ? input : {}) };
      return handleModelServicesCommand(payload, deps);
    },
    choose: (input, choice) => {
      const payload = typeof input === 'string'
        ? { op: 'choose', target: input, choice }
        : { op: 'choose', ...(isRecord(input) ? input : {}) };
      return handleModelServicesCommand(payload, deps);
    },
  };

  const stopProvide =
    isRecord(resources) && typeof resources.provide === 'function'
      ? resources.provide('service', service)
      : null;
  // 本轮没有监听、没有定时器；卸载只需收回登记的 provide，重复释放也不再动它。
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    if (isRecord(stopProvide) && typeof stopProvide.dispose === 'function') {
      stopProvide.dispose();
    }
  };
}
