/**
 * 模型服务里只留在外壳的密钥部分：设密钥、带明文测连通、把启动配置推给基座。
 * 明文只在外壳经手，不进插件、不进设置、不进日志。
 */
import {
  FENG_MODEL_LAUNCH_PATH,
  FENG_MODEL_LAUNCH_ROLES,
  FENG_MODEL_LAUNCH_SETTING_KEYS,
  MODEL_SERVICES_SETTING_KEY,
  TOKEN_HEADER,
  fengModelLaunchOf,
  modelIdsFrom,
  modelListFailure,
  modelListRequest,
  parseModelServices,
  resolveModelChoice,
  type ButlerSecretRefRequest,
  type ButlerSecretRevealResult,
  type ButlerSecretSetRequest,
  type ButlerSecretSetResult,
  type ButlerSecretState,
  type FengModelLaunch,
  type FengModelLaunchRole,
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

/** 测连通的结果：成功给模型名列表；失败给人话原因，不回显服务商原文。 */
export type ModelServicesTestResult =
  | { readonly ok: true; readonly models: readonly string[] }
  | { readonly ok: false; readonly reason: string };

/** 设密钥要用的外部能力，全部可注入：单测用假的，不碰真密钥文件。 */
export interface ModelSecretDeps {
  getSettings(): Promise<{ readonly values: Readonly<Record<string, unknown>> }>;
  secretSet(request: ButlerSecretSetRequest): Promise<ButlerSecretSetResult>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireService(values: Readonly<Record<string, unknown>>, id: unknown): ModelService {
  if (typeof id !== 'string' || id === '') {
    throw new Error('服务编号不合法');
  }
  const service = parseModelServices(values[MODEL_SERVICES_SETTING_KEY]).services.find(
    (item) => item.id === id,
  );
  if (service === undefined) {
    throw new Error('找不到这条服务，可能已被删除');
  }
  return service;
}

/** 带明文测连通：只 GET 一次模型列表，从不发提示词、不花额度；失败给人话，不回显服务商原文。 */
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

/** 设密钥：明文只进外壳密钥库，回给界面的只有状态与掩码。 */
export async function handleModelSecretCommand(
  payload: unknown,
  deps: ModelSecretDeps,
): Promise<ModelServiceKeyStatus> {
  if (!isRecord(payload)) {
    throw new Error('模型服务密钥命令格式不对');
  }
  if (payload['op'] !== 'setKey') {
    throw new Error('模型服务密钥命令不认识这个操作');
  }
  const { values } = await deps.getSettings();
  const service = requireService(values, payload['id']);
  const apiKey = payload['apiKey'];
  if (typeof apiKey !== 'string' || apiKey.trim() === '') {
    throw new Error('密钥要是非空的文字');
  }
  const result = await deps.secretSet({
    secretRef: service.secretRef,
    plaintext: apiKey,
    providerType: service.type,
  });
  return { state: result.state, maskedTail: result.maskedTail };
}

/** 把启动配置推给基座要用的外部能力，全部可注入。 */
export interface FengModelLaunchSyncDeps {
  getSettings(): Promise<{ readonly values: Readonly<Record<string, unknown>> }>;
  secretReveal(request: ButlerSecretRefRequest): Promise<ButlerSecretRevealResult>;
  readonly fetch: typeof fetch;
  readonly port: number;
  readonly token: string;
  readonly timeoutMs?: number;
}

/** set：推上去了；cleared：没选或密钥用不了，已清掉，风走默认；failed：基座没收下。 */
export type FengModelLaunchSyncOutcome = 'set' | 'cleared' | 'failed';

/**
 * 按设置算出这一位要交给风的模型（风这个成员、当管家）；
 * 没选、服务关了、模型不在清单里或带密钥的服务密钥解不开，都是 null。
 */
async function resolveFengModelLaunch(
  deps: Pick<FengModelLaunchSyncDeps, 'getSettings' | 'secretReveal'>,
  role: FengModelLaunchRole = 'feng',
): Promise<FengModelLaunch | null> {
  const { values } = await deps.getSettings();
  const { services } = parseModelServices(values[MODEL_SERVICES_SETTING_KEY]);
  const chosen = resolveModelChoice(services, values[FENG_MODEL_LAUNCH_SETTING_KEYS[role]]);
  if (chosen === null) return null;
  // 编号 0 是本机或局域网免密服务（Ollama、LM Studio 这类）：密钥库里没有这一项，
  // 不去取；空密钥一路传到风命令行，命令行交给模型客户端时换成占位常量。
  if (chosen.service.secretRef === 0) {
    return fengModelLaunchOf(chosen.service, chosen.model, '');
  }
  const revealed = await deps.secretReveal({ secretRef: chosen.service.secretRef });
  return revealed.ok ? fengModelLaunchOf(chosen.service, chosen.model, revealed.plaintext) : null;
}

async function syncRole(
  deps: FengModelLaunchSyncDeps,
  role: FengModelLaunchRole,
): Promise<FengModelLaunchSyncOutcome> {
  try {
    const launch = await resolveFengModelLaunch(deps, role);
    const response = await deps.fetch(
      `http://127.0.0.1:${deps.port}${FENG_MODEL_LAUNCH_PATH}?role=${role}`,
      {
        method: launch === null ? 'DELETE' : 'PUT',
        headers: { 'content-type': 'application/json', [TOKEN_HEADER]: deps.token },
        ...(launch === null ? {} : { body: JSON.stringify(launch) }),
        signal: AbortSignal.timeout(deps.timeoutMs ?? 3000),
      },
    );
    if (!response.ok) return 'failed';
    return launch === null ? 'cleared' : 'set';
  } catch {
    return 'failed';
  }
}

/**
 * 把风的模型启动配置推给基座（只放内存），风这个成员、当管家两位各推一份；算不出来就清掉，走默认。
 * 回风这个成员那一位的结果，管家那一位没推上也算 failed。失败只回类别，密钥不进返回值、日志和错误。
 */
export async function syncFengModelLaunch(
  deps: FengModelLaunchSyncDeps,
): Promise<FengModelLaunchSyncOutcome> {
  const outcomes = await Promise.all(FENG_MODEL_LAUNCH_ROLES.map((role) => syncRole(deps, role)));
  return outcomes.includes('failed') ? 'failed' : (outcomes[0] ?? 'failed');
}
