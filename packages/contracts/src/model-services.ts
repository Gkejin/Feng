/**
 * 模型服务：用户自己接入的第三方模型，照同类桌面 AI 产品的做法。
 * 设置里只存接口地址、选用的模型和密钥编号；密钥本体由外壳加密保存，不进设置、不进界面。
 * 纯逻辑，界面、外壳和插件共用，不依赖 Node 内置模块。
 */

export type ModelServiceType = 'anthropic' | 'openai-compatible';

export const MODEL_SERVICE_TYPES: readonly ModelServiceType[] = ['anthropic', 'openai-compatible'];

export interface ModelServiceTypeInfo {
  readonly label: string;
  /** 新建这一类服务时预填的地址；Anthropic 不带 /v1，OpenAI 兼容带到 /v1。 */
  readonly baseUrl: string;
  /** 密钥输入框下面那句提示。 */
  readonly keyHint: string;
}

export const MODEL_SERVICE_TYPE_INFO: Readonly<Record<ModelServiceType, ModelServiceTypeInfo>> = {
  anthropic: {
    label: 'Anthropic',
    baseUrl: 'https://api.anthropic.com',
    keyHint: '在 Claude 控制台建的 API 密钥；Max 订阅每月送的 API 额度也从这里用',
  },
  'openai-compatible': {
    label: 'OpenAI 兼容',
    baseUrl: 'https://api.openai.com/v1',
    keyHint:
      '服务商给的 API 密钥；地址填到 /v1 为止。也支持云端密钥，本机或局域网免密服务留空或任填',
  },
};

export interface ModelService {
  /** 稳定编号，只含小写字母、数字和短横；选用模型时按它找服务。 */
  readonly id: string;
  readonly name: string;
  readonly type: ModelServiceType;
  readonly baseUrl: string;
  /** 用户勾选进来、可供挑选的模型名。 */
  readonly models: readonly string[];
  /** 外壳密钥库里的编号；密钥本体不在这里。 */
  readonly secretRef: number;
  readonly enabled: boolean;
}

/** 服务清单存成一段 JSON 文本，和「主题覆盖」一样走普通文本设置项。 */
export const MODEL_SERVICES_SETTING_KEY = 'models.services';
/** 主助手用哪个模型：「服务编号/模型名」，空串是默认。 */
export const BUTLER_MODEL_SETTING_KEY = 'butler.model';
/** 风这个成员用哪个模型：「服务编号/模型名」，空串是默认的 Magpie 路由组。 */
export const FENG_MODEL_SETTING_KEY = 'feng.model';
/** 知识库问答扩词重排与问答用的对话模型：填 feng 复用风当前模型，也可填「服务编号/模型名」。 */
export const KNOWLEDGE_CHAT_SETTING_KEY = 'knowledge.chatModel';
/** 知识库主力对话模型复用风当前模型时填这个值。 */
export const KNOWLEDGE_CHAT_REUSE_FENG = 'feng';

/**
 * 读设置里存的资料库主力模型，几处读法统一（模型服务清单、资料库搜索、设置页）：
 * - 没存过或不是文字：按出厂值，跟着风用的那个（feng）；
 * - 前后空白去掉；「跟着风用的那个」不分大小写都认成 feng（老版本界面写的就是 feng，手改设置写成 Feng 也认）；
 * - 空串是不用对话模型、只查索引；其余是「服务编号/模型名」，原样交回。
 */
export function knowledgeChatChoiceOf(value: unknown): string {
  if (typeof value !== 'string') return KNOWLEDGE_CHAT_REUSE_FENG;
  const trimmed = value.trim();
  return trimmed.toLowerCase() === KNOWLEDGE_CHAT_REUSE_FENG ? KNOWLEDGE_CHAT_REUSE_FENG : trimmed;
}
/** 知识问答按意思找用哪个嵌入模型：只认 OpenAI 兼容服务，空串是只按词找。 */
export const KNOWLEDGE_EMBEDDING_SETTING_KEY = 'knowledge.embeddingModel';

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/u;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** 地址去掉结尾的斜杠；Anthropic 的地址再去掉结尾的 /v1，请求时统一补。 */
export function normalizeBaseUrl(type: ModelServiceType, baseUrl: string): string {
  let value = baseUrl.trim().replace(/\/+$/u, '');
  if (type === 'anthropic') value = value.replace(/\/v1$/u, '');
  return value;
}

function isHttpUrl(value: string): boolean {
  return /^https?:\/\/[^\s/]+/iu.test(value);
}

/**
 * 读设置里的服务清单。坏掉的条目跳过并说明原因，不让一条坏数据拖垮整页；
 * 编号或密钥编号重复的，后面那条跳过。
 */
export function parseModelServices(raw: unknown): {
  readonly services: readonly ModelService[];
  readonly problems: readonly string[];
} {
  let value: unknown = raw;
  if (typeof raw === 'string') {
    if (raw.trim() === '') return { services: [], problems: [] };
    try {
      value = JSON.parse(raw) as unknown;
    } catch {
      return { services: [], problems: ['模型服务清单不是有效的 JSON，已当作空清单'] };
    }
  }
  if (!Array.isArray(value)) {
    return {
      services: [],
      problems: raw === undefined ? [] : ['模型服务清单不是列表，已当作空清单'],
    };
  }
  const services: ModelService[] = [];
  const problems: string[] = [];
  const ids = new Set<string>();
  const refs = new Set<number>();
  value.forEach((item: unknown, index) => {
    const label = `第 ${index + 1} 条服务`;
    if (!isRecord(item)) {
      problems.push(`${label}不是对象，已跳过`);
      return;
    }
    const id = text(item['id']);
    const type = item['type'];
    const name = text(item['name']);
    const secretRef = item['secretRef'];
    if (!ID_PATTERN.test(id)) {
      problems.push(`${label}的编号只能用小写字母、数字和短横，已跳过`);
      return;
    }
    if (type !== 'anthropic' && type !== 'openai-compatible') {
      problems.push(`${label}的类型只能是 Anthropic 或 OpenAI 兼容，已跳过`);
      return;
    }
    const baseUrl = normalizeBaseUrl(type, text(item['baseUrl']));
    if (!isHttpUrl(baseUrl)) {
      problems.push(`${label}的地址要以 http:// 或 https:// 开头，已跳过`);
      return;
    }
    if (typeof secretRef !== 'number' || !Number.isInteger(secretRef) || secretRef < 0) {
      problems.push(`${label}的密钥编号坏了，已跳过`);
      return;
    }
    // 0 是免密服务：不占密钥编号，也不参与重复编号校验。
    if (ids.has(id) || (secretRef !== 0 && refs.has(secretRef))) {
      problems.push(`${label}和前面的服务重复，已跳过`);
      return;
    }
    ids.add(id);
    if (secretRef !== 0) refs.add(secretRef);
    const models = Array.isArray(item['models'])
      ? [...new Set(item['models'].map(text).filter((model) => model !== ''))]
      : [];
    services.push({
      id,
      name: name === '' ? MODEL_SERVICE_TYPE_INFO[type].label : name,
      type,
      baseUrl,
      models,
      secretRef,
      enabled: item['enabled'] !== false,
    });
  });
  return { services, problems };
}

export function serializeModelServices(services: readonly ModelService[]): string {
  return JSON.stringify(services);
}

/** 新服务的编号：按名字取能用的字符，撞了就加序号。 */
export function newServiceId(name: string, taken: readonly string[]): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, '-')
      .replace(/^-+|-+$/gu, '')
      .slice(0, 32) || 'service';
  let id = base;
  for (let index = 2; taken.includes(id); index += 1) id = `${base}-${index}`;
  return id;
}

/** 新服务的密钥编号：比已有的都大一。 */
export function nextSecretRef(services: readonly ModelService[]): number {
  return services.reduce((max, service) => Math.max(max, service.secretRef), 0) + 1;
}

/** 选用某个服务的某个模型，写成「服务编号/模型名」。 */
export function modelChoice(serviceId: string, model: string): string {
  return `${serviceId}/${model}`;
}

export function parseModelChoice(value: unknown): { serviceId: string; model: string } | null {
  const raw = text(value);
  const slash = raw.indexOf('/');
  if (slash <= 0 || slash === raw.length - 1) return null;
  return { serviceId: raw.slice(0, slash), model: raw.slice(slash + 1) };
}

/** 按选用找到能用的服务和模型；服务没了、关了或模型不在清单里，都当没选、退回默认。 */
export function resolveModelChoice(
  services: readonly ModelService[],
  choice: unknown,
): { readonly service: ModelService; readonly model: string } | null {
  const parsed = parseModelChoice(choice);
  if (parsed === null) return null;
  const service = services.find((item) => item.id === parsed.serviceId && item.enabled);
  if (service?.models.includes(parsed.model) !== true) return null;
  return { service, model: parsed.model };
}

/**
 * 测连通、取模型列表用的请求：只列模型，从不发提示词，不花额度。
 * Anthropic 用 x-api-key 加版本头；OpenAI 兼容用 Bearer；密钥留空时不发鉴权头，给本机或局域网免密服务用。
 */
export function modelListRequest(
  type: ModelServiceType,
  baseUrl: string,
  apiKey: string,
): { readonly url: string; readonly headers: Readonly<Record<string, string>> } {
  const base = normalizeBaseUrl(type, baseUrl);
  const key = apiKey.trim();
  if (type === 'anthropic') {
    return {
      url: `${base}/v1/models?limit=100`,
      headers: {
        ...(key === '' ? {} : { 'x-api-key': key }),
        'anthropic-version': '2023-06-01',
      },
    };
  }
  return {
    url: `${base}/models`,
    headers: key === '' ? {} : { Authorization: `Bearer ${key}` },
  };
}

/** 从模型列表接口的返回里取模型名；两家的返回都是 { data: [{ id }] }。 */
export function modelIdsFrom(body: unknown): string[] {
  if (!isRecord(body) || !Array.isArray(body['data'])) return [];
  return [
    ...new Set(
      body['data']
        .map((item: unknown) => (isRecord(item) ? text(item['id']) : ''))
        .filter((id) => id !== ''),
    ),
  ];
}

/** 测连通失败时给人话：按状态码分，不回显服务商的原文（可能带密钥片段）。 */
export function modelListFailure(status: number): string {
  if (status === 401 || status === 403) return '密钥不对或没有权限，去服务商那边核对密钥';
  if (status === 404) return '地址不对：这个地址上找不到模型列表';
  if (status === 429) return '请求太多被限流了，过一会儿再试';
  if (status >= 500) return '服务商那边出错了，过一会儿再试';
  return `服务商返回了 ${status}，没取到模型列表`;
}

/**
 * 按意思找：把一批段落交给 OpenAI 兼容的 /embeddings 接口算向量。Anthropic 没有这个接口。
 * 每批条数有上限，免得一次请求太大被服务商拒掉。
 */
export const EMBEDDING_BATCH_SIZE = 32;

export function embeddingRequest(
  baseUrl: string,
  apiKey: string,
  model: string,
  inputs: readonly string[],
): {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
} {
  const key = apiKey.trim();
  return {
    url: `${normalizeBaseUrl('openai-compatible', baseUrl)}/embeddings`,
    headers: {
      ...(key === '' ? {} : { Authorization: `Bearer ${key}` }),
      'content-type': 'application/json',
    },
    body: JSON.stringify({ model, input: inputs, encoding_format: 'float' }),
  };
}

/** 从 /embeddings 的返回里按 index 取回向量；条数对不上或不是数字就当没取到。 */
export function embeddingsFrom(body: unknown, expected: number): number[][] | null {
  if (!isRecord(body) || !Array.isArray(body['data'])) return null;
  const rows: { index: number; vector: number[] }[] = [];
  for (const item of body['data'] as unknown[]) {
    if (!isRecord(item) || !Array.isArray(item['embedding'])) return null;
    const vector = item['embedding'] as unknown[];
    if (vector.length === 0 || !vector.every((value) => typeof value === 'number')) return null;
    rows.push({
      index: typeof item['index'] === 'number' ? item['index'] : rows.length,
      vector,
    });
  }
  if (rows.length !== expected) return null;
  return rows.sort((left, right) => left.index - right.index).map((row) => row.vector);
}

/** 算向量失败时的人话：按状态码分，不回显服务商原文。 */
export function embeddingFailure(status: number): string {
  if (status === 400 || status === 404)
    return '这个模型不能用来按意思找，换一个名字里带 embedding 或 bge 的';
  return modelListFailure(status);
}

/**
 * 风这个成员改用自己接入的模型时，启动它要的东西。
 * 壳在主进程里解出密钥后推给基座，基座只放内存、不落盘；风成员每次启动时取一次，
 * 经环境变量交给风的进程（只给这一个子进程，不进日志和状态事件）。
 */
export interface FengModelLaunch {
  readonly api: 'anthropic-messages' | 'openai-completions';
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string;
}

/** 基座上的内核服务名：`get(位)` 给那一位当前的启动配置，没选就是 null。 */
export const FENG_MODEL_LAUNCH_SERVICE = 'models:feng-launch';
/** 基座的 HTTP 路径：壳带基座令牌 PUT 一份配置、DELETE 清掉，`?role=` 指哪一位。 */
export const FENG_MODEL_LAUNCH_PATH = '/models/feng-launch';

/**
 * 风有两个用处，各选各的模型：风这个成员（feng），和当主助手（butler，就是用风）。
 * 主助手没选时用风这个成员的。
 */
export const FENG_MODEL_LAUNCH_ROLES = ['feng', 'butler'] as const;
export type FengModelLaunchRole = (typeof FENG_MODEL_LAUNCH_ROLES)[number];
export const FENG_MODEL_LAUNCH_SETTING_KEYS: Readonly<Record<FengModelLaunchRole, string>> = {
  feng: FENG_MODEL_SETTING_KEY,
  butler: BUTLER_MODEL_SETTING_KEY,
};

export function parseFengModelLaunchRole(value: unknown): FengModelLaunchRole | null {
  if (value === undefined || value === null || value === '') return 'feng';
  return FENG_MODEL_LAUNCH_ROLES.includes(value as FengModelLaunchRole)
    ? (value as FengModelLaunchRole)
    : null;
}

/** 主助手那个群的编号：首次打开时建，群里的风按主助手那一位起。 */
export const BUTLER_GROUP_ID = 'group-butler';

/** 风的进程认的环境变量名，和 apps/风 里读的一一对应。 */
export const FENG_MODEL_ENV = {
  api: 'FENG_MODEL_API',
  baseUrl: 'FENG_MODEL_BASE_URL',
  model: 'FENG_MODEL_ID',
  apiKey: 'FENG_MODEL_API_KEY',
} as const;

export function fengModelLaunchOf(
  service: ModelService,
  model: string,
  apiKey: string,
): FengModelLaunch {
  return {
    api: service.type === 'anthropic' ? 'anthropic-messages' : 'openai-completions',
    baseUrl: normalizeBaseUrl(service.type, service.baseUrl),
    model,
    apiKey,
  };
}

/** 推过来的配置先过一遍：接口只认两种、地址模型非空；密钥给了必须是文字，空串是免密启动。 */
export function parseFengModelLaunch(value: unknown): FengModelLaunch | null {
  if (!isRecord(value)) return null;
  const api = value['api'];
  const baseUrl = text(value['baseUrl']);
  const model = text(value['model']);
  const apiKey = value['apiKey'];
  if (api !== 'anthropic-messages' && api !== 'openai-completions') return null;
  if (!isHttpUrl(baseUrl) || model === '' || typeof apiKey !== 'string') return null;
  // 只有严格空串是免密；只含空白的密钥照旧按不合格处理。
  if (apiKey !== '' && apiKey.trim() === '') return null;
  return { api, baseUrl, model, apiKey };
}

/** 启动风的进程时并进去的环境变量；没选就是空对象，风照旧读自己的设置。 */
export function fengModelEnv(launch: FengModelLaunch | null): Record<string, string> {
  if (launch === null) return {};
  return {
    [FENG_MODEL_ENV.api]: launch.api,
    [FENG_MODEL_ENV.baseUrl]: launch.baseUrl,
    [FENG_MODEL_ENV.model]: launch.model,
    [FENG_MODEL_ENV.apiKey]: launch.apiKey,
  };
}
