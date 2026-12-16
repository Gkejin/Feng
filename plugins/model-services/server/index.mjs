/**
 * 「模型服务」插件后端：只搬外壳里不依赖 Electron 的纯逻辑。
 * 设置从 ctx / resources 取；密钥的存、看状态、清除、测服务一律请本体代办，
 * 插件进程不碰密钥明文，明文只在本体用 butlerSecretManager 经手。
 * 命令事件只做校验和转交，数据仍走下面的 service；setKey 留在外壳专用通道。
 */
import {
  askHost,
  BUTLER_MODEL_SETTING_KEY,
  FENG_MODEL_SETTING_KEY,
  KNOWLEDGE_CHAT_REUSE_FENG,
  KNOWLEDGE_CHAT_SETTING_KEY,
  knowledgeChatChoiceOf,
  KNOWLEDGE_EMBEDDING_SETTING_KEY,
  MODEL_SERVICES_SETTING_KEY,
  modelListRequest,
  newServiceId,
  nextSecretRef,
  parseModelChoice,
  parseModelServices,
  resolveModelChoice,
  serializeModelServices,
} from '@feng/contracts';
import {
  MODEL_SERVICES_COMMAND_EVENT,
  handleModelServicesCommand as handlePluginCommand,
} from './commands.mjs';
import { buildFengLaunchPayload } from './feng-launch.mjs';

const SECRET_CAPABILITY = 'modelServicesSecret';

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

/**
 * 插件进程拿不到密钥明文：status / clear / test 都经 askHost 请本体代办，
 * 只传设置里那项服务的编号和模型名；地址、密钥编号由本体按编号查，回包只有状态掩码或
 * { ok, models, reason }。
 * 单测经 resources.askHost 注入假代办；真实运行用契约里的 askHost 走 host/request。
 */
function createDeps(ctx, resources) {
  const settings = (() => {
    try {
      return ctx['settings:service'];
    } catch {
      return null;
    }
  })();
  // 单元测试可经 resources 注入假设置服务；真实运行走基座提供的 settings:service。
  const settingsService = isRecord(resources?.settingsService)
    ? resources.settingsService
    : settings;

  const hostAsk =
    isRecord(resources) && typeof resources.askHost === 'function'
      ? resources.askHost
      : (op, args) => askHost(ctx, op, args);

  function secretHost(op, args) {
    return hostAsk(SECRET_CAPABILITY, { op, ...args });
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
    secretStatus: (serviceId) => secretHost('status', { serviceId }),
    secretClear: (serviceId) => secretHost('clear', { serviceId }),
    secretTest: (args) => secretHost('test', args),
  };
}

/**
 * 逐条查密钥状态，只取状态与掩码，不取明文。
 * 某一条查不出来（本体没回、回包坏了）只把这条标成 unknown 并记进 problems，
 * 其余照常返回，不让整页清单跟着抛错。
 */
async function buildView(deps) {
  const { values } = await deps.getSettings();
  const { services, problems: listedProblems } = parseModelServices(
    values[MODEL_SERVICES_SETTING_KEY],
  );
  const problems = [...listedProblems];
  const keys = {};
  for (const service of services) {
    if (service.secretRef === 0) {
      // 免密服务没有密钥可查：直接记 optional，也不惊动本体代办。
      keys[service.id] = { state: 'optional', maskedTail: '' };
      continue;
    }
    try {
      const status = await deps.secretStatus(service.id);
      keys[service.id] = { state: status.state, maskedTail: status.maskedTail };
    } catch (error) {
      const reason = error instanceof Error && error.message !== '' ? error.message : '原因不明';
      keys[service.id] = { state: 'unknown', maskedTail: '' };
      problems.push(`${service.name}（${service.id}）的密钥状态没查出来：${reason}`);
    }
  }
  return {
    services,
    problems,
    keys,
    butlerModel: textOf(values, BUTLER_MODEL_SETTING_KEY),
    fengModel: textOf(values, FENG_MODEL_SETTING_KEY),
    knowledgeChatModel: knowledgeChatChoiceOf(values[KNOWLEDGE_CHAT_SETTING_KEY]),
    knowledgeModel: textOf(values, KNOWLEDGE_EMBEDDING_SETTING_KEY),
  };
}

/** 只拼模型列表请求；明文只在本体测服务时用，插件侧只留这个纯构造函数。 */
export function buildModelListRequest(type, baseUrl, apiKey) {
  return modelListRequest(type, baseUrl, apiKey);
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
  const noKey = payload['noKey'] === true || input['noKey'] === true;

  const rawId = input['id'];
  const id = typeof rawId === 'string' && rawId !== '' ? rawId : null;
  const { values } = await deps.getSettings();
  const current = readServices(values);
  if (id !== null && !current.some((item) => item.id === id)) {
    throw new Error('找不到这条服务，可能已被删除');
  }
  const targetId =
    id ??
    newServiceId(
      name,
      current.map((item) => item.id),
    );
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
            // 密钥编号由后端分配：免密服务固定 0（不占密钥编号），其余比已有的都大一。
            secretRef: noKey ? 0 : nextSecretRef(current),
            enabled,
          },
        ]
      : current.map((item) =>
          item.id === id
            ? {
                ...item,
                name,
                type,
                baseUrl,
                models,
                enabled,
                secretRef: noKey ? 0 : item.secretRef,
              }
            : item,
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
  // 先请本体清密钥再删清单：服务删了就没人再引用这个编号。
  await deps.secretClear(service.id);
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
  if (choiceTargetsService(values[KNOWLEDGE_CHAT_SETTING_KEY], service.id)) {
    patch[KNOWLEDGE_CHAT_SETTING_KEY] = '';
  }
  if (choiceTargetsService(values[KNOWLEDGE_EMBEDDING_SETTING_KEY], service.id)) {
    patch[KNOWLEDGE_EMBEDDING_SETTING_KEY] = '';
  }
  await deps.patchSettings(patch);
  return buildView(deps);
}

async function clearServiceKey(deps, payload) {
  const { values } = await deps.getSettings();
  const service = requireService(values, payload['id']);
  await deps.secretClear(service.id);
  return buildView(deps);
}

async function testService(deps, payload) {
  const { values } = await deps.getSettings();
  const service = requireService(values, payload['id']);
  // 明文由本体领取并当场发请求；插件只拿得到结果，不碰密钥。
  const model = payload['model'];
  const result = await deps.secretTest(
    typeof model === 'string' && model !== ''
      ? { serviceId: service.id, model }
      : { serviceId: service.id },
  );
  if (!isRecord(result)) {
    throw new Error('本体测服务的回包格式不对');
  }
  if (result['ok'] === true) {
    return { ok: true, models: Array.isArray(result['models']) ? result['models'] : [] };
  }
  return {
    ok: false,
    reason:
      typeof result['reason'] === 'string' && result['reason'] !== ''
        ? result['reason']
        : '测服务失败：检查密钥和地址',
  };
}

async function chooseModel(deps, payload) {
  const target = payload['target'];
  if (
    target !== 'butler' &&
    target !== 'feng' &&
    target !== 'knowledge' &&
    target !== 'knowledgeChat'
  ) {
    throw new Error('选用目标只能是主会话、风、资料库按意思找或资料库主力模型');
  }
  const choice = payload['choice'];
  if (typeof choice !== 'string') {
    throw new Error('选用内容要是文字');
  }
  const { values } = await deps.getSettings();
  const services = readServices(values);

  if (target === 'knowledgeChat') {
    // feng 是复用风当前模型的暗号；空串回到默认，其余按服务编号/模型名认。
    const value = knowledgeChatChoiceOf(choice);
    const resolved =
      value === '' || value === KNOWLEDGE_CHAT_REUSE_FENG
        ? null
        : resolveModelChoice(services, value);
    if (value !== '' && value !== KNOWLEDGE_CHAT_REUSE_FENG && resolved === null) {
      throw new Error('这个选用认不出来：填 feng 或选清单里已启用服务的模型');
    }
    await deps.patchSettings({ [KNOWLEDGE_CHAT_SETTING_KEY]: value });
    return buildView(deps);
  }

  const resolved = choice === '' ? null : resolveModelChoice(services, choice);
  if (choice !== '' && resolved === null) {
    throw new Error('这个选用认不出来：要选清单里已启用服务的模型');
  }
  if (
    target === 'knowledge' &&
    resolved !== null &&
    resolved.service.type !== 'openai-compatible'
  ) {
    throw new Error(
      'Anthropic 的模型不能用来按意思找，要选 OpenAI 兼容服务里名字带 embedding 或 bge 的模型',
    );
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
      const payload =
        isRecord(input) && ('service' in input || 'op' in input)
          ? { op: 'save', ...input }
          : { op: 'save', service: input };
      return handleModelServicesCommand(payload, deps);
    },
    remove: (input) => {
      const payload =
        typeof input === 'string'
          ? { op: 'remove', id: input }
          : { op: 'remove', ...(isRecord(input) ? input : {}) };
      return handleModelServicesCommand(payload, deps);
    },
    clearKey: (input) => {
      const payload =
        typeof input === 'string'
          ? { op: 'clearKey', id: input }
          : { op: 'clearKey', ...(isRecord(input) ? input : {}) };
      return handleModelServicesCommand(payload, deps);
    },
    test: (input) => {
      const payload =
        typeof input === 'string'
          ? { op: 'test', id: input }
          : { op: 'test', ...(isRecord(input) ? input : {}) };
      return handleModelServicesCommand(payload, deps);
    },
    fengLaunch: async () => {
      const { values } = await deps.getSettings();
      return buildFengLaunchPayload(values);
    },
    choose: (input, choice) => {
      const payload =
        typeof input === 'string'
          ? { op: 'choose', target: input, choice }
          : { op: 'choose', ...(isRecord(input) ? input : {}) };
      return handleModelServicesCommand(payload, deps);
    },
  };

  const stopProvide =
    isRecord(resources) && typeof resources.provide === 'function'
      ? resources.provide('service', service)
      : null;

  // 命令事件只做校验和转交，数据仍走上面的 service；回执经状态事件发回外壳。
  const stopCommand =
    typeof ctx?.on === 'function'
      ? ctx.on(MODEL_SERVICES_COMMAND_EVENT, (payload) =>
          handlePluginCommand(ctx, service, payload),
        )
      : null;

  // 没有定时器；卸载收回 provide 与命令监听，重复释放也不再动它们。
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    if (typeof stopCommand === 'function') stopCommand();
    if (isRecord(stopProvide) && typeof stopProvide.dispose === 'function') {
      stopProvide.dispose();
    }
  };
}
