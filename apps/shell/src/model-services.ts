/**
 * 「模型服务」命令通道的纯逻辑：界面经它增删改服务、存密钥、测连通、选模型。
 * 依赖全部可注入，单测用假的；密钥只在主进程经手，明文不回界面、不进设置、不进日志。
 */
import {
  BUTLER_MODEL_SETTING_KEY,
  FENG_MODEL_SETTING_KEY,
  KNOWLEDGE_EMBEDDING_SETTING_KEY,
  MODEL_SERVICES_SETTING_KEY,
  modelIdsFrom,
  modelListFailure,
  modelListRequest,
  newServiceId,
  nextSecretRef,
  parseModelChoice,
  parseModelServices,
  resolveModelChoice,
  serializeModelServices,
  type ButlerSecretClearResult,
  type ButlerSecretRefRequest,
  type ButlerSecretRevealResult,
  type ButlerSecretSetRequest,
  type ButlerSecretSetResult,
  type ButlerSecretState,
  type ButlerSecretStatus,
  type ModelService,
  type ModelServiceType,
} from '@feng/contracts';

/** 测连通的等待上限：15 秒没回就当连不上。 */
const TEST_TIMEOUT_MS = 15_000;

/** 一条服务的密钥状态：只有状态与掩码，永远没有明文。 */
export interface ModelServiceKeyStatus {
  readonly state: ButlerSecretState;
  readonly maskedTail: string | null;
}

/** 界面要的一份模型服务状态：清单、解析问题、每条服务的密钥状态、两处选用。 */
export interface ModelServicesView {
  readonly services: readonly ModelService[];
  readonly problems: readonly string[];
  readonly keys: Readonly<Record<string, ModelServiceKeyStatus>>;
  readonly butlerModel: string;
  readonly fengModel: string;
  /** 知识问答按意思找用的嵌入模型，空串是只按词找。 */
  readonly knowledgeModel: string;
}

/** 测连通的结果：成功给模型名列表；失败给人话原因，不回显服务商原文。 */
export type ModelServicesTestResult =
  | { readonly ok: true; readonly models: readonly string[] }
  | { readonly ok: false; readonly reason: string };

/** 处理命令要用的外部能力，全部可注入：单测用假的，不联网、不碰真密钥文件。 */
export interface ModelServicesDeps {
  getSettings(): Promise<{ readonly values: Readonly<Record<string, unknown>> }>;
  patchSettings(values: Readonly<Record<string, unknown>>): Promise<unknown>;
  secretSet(request: ButlerSecretSetRequest): Promise<ButlerSecretSetResult>;
  secretStatus(request: ButlerSecretRefRequest): Promise<ButlerSecretStatus>;
  secretClear(request: ButlerSecretRefRequest): Promise<ButlerSecretClearResult>;
  secretReveal(request: ButlerSecretRefRequest): Promise<ButlerSecretRevealResult>;
  fetch: typeof fetch;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textOf(values: Readonly<Record<string, unknown>>, key: string): string {
  const value = values[key];
  return typeof value === 'string' ? value : '';
}

function readServices(values: Readonly<Record<string, unknown>>): readonly ModelService[] {
  return parseModelServices(values[MODEL_SERVICES_SETTING_KEY]).services;
}

/** 「服务编号/模型名」指的是不是这条服务。 */
function choiceTargetsService(value: unknown, serviceId: string): boolean {
  const parsed = parseModelChoice(value);
  return parsed !== null && parsed.serviceId === serviceId;
}

function requireService(values: Readonly<Record<string, unknown>>, id: unknown): ModelService {
  if (typeof id !== 'string' || id === '') {
    throw new Error('服务编号不合法');
  }
  const service = readServices(values).find((item) => item.id === id);
  if (service === undefined) {
    throw new Error('找不到这条服务，可能已被删除');
  }
  return service;
}

/** 读设置里的清单并逐条查密钥状态，拼成界面要的一份状态。 */
async function buildView(deps: ModelServicesDeps): Promise<ModelServicesView> {
  const { values } = await deps.getSettings();
  const { services, problems } = parseModelServices(values[MODEL_SERVICES_SETTING_KEY]);
  const keys: Record<string, ModelServiceKeyStatus> = {};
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

/** 测连通：只 GET 一次模型列表，从不发提示词、不花额度；失败给人话，不回显服务商原文。 */
export async function testModelService(
  service: { readonly type: ModelServiceType; readonly baseUrl: string; readonly apiKey: string },
  fetchImpl: typeof fetch,
): Promise<ModelServicesTestResult> {
  const request = modelListRequest(service.type, service.baseUrl, service.apiKey);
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
    let body: unknown = null;
    try {
      body = JSON.parse(await response.text()) as unknown;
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

async function saveService(
  deps: ModelServicesDeps,
  payload: Readonly<Record<string, unknown>>,
): Promise<ModelServicesView> {
  const input = payload['service'];
  if (!isRecord(input)) {
    throw new Error('服务资料格式不对');
  }
  const name = input['name'];
  const type = input['type'];
  const baseUrl = input['baseUrl'];
  const models = input['models'];
  const enabled = input['enabled'];
  if (typeof name !== 'string') {
    throw new Error('服务名称要是文字');
  }
  if (type !== 'anthropic' && type !== 'openai-compatible') {
    throw new Error('服务类型只能是 Anthropic 或 OpenAI 兼容');
  }
  if (typeof baseUrl !== 'string') {
    throw new Error('服务地址要是文字');
  }
  if (
    !Array.isArray(models) ||
    !models.every((item: unknown): item is string => typeof item === 'string')
  ) {
    throw new Error('可选模型要是文字列表');
  }
  if (typeof enabled !== 'boolean') {
    throw new Error('启用开关要是布尔值');
  }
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
            // 密钥编号由壳分配：新建比已有的都大一，改的沿用原编号，界面传不了。
            secretRef: nextSecretRef(current),
            enabled,
          },
        ]
      : current.map((item) =>
          item.id === id ? { ...item, name, type, baseUrl, models, enabled } : item,
        );
  // 整份清单过一遍解析：编号、类型、地址有问题都在这里报出来，过不了就不写。
  const parsed = parseModelServices(next);
  if (parsed.problems.length > 0) {
    throw new Error(parsed.problems.join('；'));
  }
  await deps.patchSettings({
    [MODEL_SERVICES_SETTING_KEY]: serializeModelServices(parsed.services),
  });
  return buildView(deps);
}

async function removeService(
  deps: ModelServicesDeps,
  payload: Readonly<Record<string, unknown>>,
): Promise<ModelServicesView> {
  const { values } = await deps.getSettings();
  const service = requireService(values, payload['id']);
  // 先清密钥再删清单：服务删了就没人再引用这个编号，密文留着只会添乱。
  await deps.secretClear({ secretRef: service.secretRef });
  const rest = readServices(values).filter((item) => item.id !== service.id);
  const patch: Record<string, unknown> = {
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

async function setServiceKey(
  deps: ModelServicesDeps,
  payload: Readonly<Record<string, unknown>>,
): Promise<ModelServiceKeyStatus> {
  const { values } = await deps.getSettings();
  const service = requireService(values, payload['id']);
  const apiKey = payload['apiKey'];
  if (typeof apiKey !== 'string' || apiKey.trim() === '') {
    throw new Error('密钥要是非空的文字');
  }
  // 明文只进外壳密钥库；回给界面的只有状态与掩码。
  const result = await deps.secretSet({
    secretRef: service.secretRef,
    plaintext: apiKey,
    providerType: service.type,
  });
  return { state: result.state, maskedTail: result.maskedTail };
}

async function clearServiceKey(
  deps: ModelServicesDeps,
  payload: Readonly<Record<string, unknown>>,
): Promise<ModelServicesView> {
  const { values } = await deps.getSettings();
  const service = requireService(values, payload['id']);
  await deps.secretClear({ secretRef: service.secretRef });
  return buildView(deps);
}

async function testService(
  deps: ModelServicesDeps,
  payload: Readonly<Record<string, unknown>>,
): Promise<ModelServicesTestResult> {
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

async function chooseModel(
  deps: ModelServicesDeps,
  payload: Readonly<Record<string, unknown>>,
): Promise<ModelServicesView> {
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
  if (
    target === 'knowledge' &&
    resolved !== null &&
    resolved.service.type !== 'openai-compatible'
  ) {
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

/** 处理界面发来的模型服务命令；每个 op 自己校验参数，坏数据一律拒绝并说明。 */
export function handleModelServicesCommand(
  payload: unknown,
  deps: ModelServicesDeps,
): Promise<unknown> {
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
