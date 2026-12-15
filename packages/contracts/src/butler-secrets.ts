/** 主助手密钥的三个 IPC 通道：界面只能拿状态与掩码，永远拿不到明文。 */
export const BUTLER_SECRET_SET_CHANNEL = 'butler:secret-set';
export const BUTLER_SECRET_STATUS_CHANNEL = 'butler:secret-status';
export const BUTLER_SECRET_CLEAR_CHANNEL = 'butler:secret-clear';

/** 由外壳发给基座的问话 IPC；基座再经插件事件通道转给主助手插件（butler）。 */
export const HOST_BUTLER_ASK_CHANNEL = 'host:butler-ask';

/** 基座收一次性明文的本机 HTTP 路径，走基座现有的来源、令牌、限流校验。 */
export const BUTLER_SECRET_PUSH_PATH = '/butler/secret';

/** 一次性明文最长存活 30 秒；外壳发的时候也按这个窗口取 expiresAt。 */
export const BUTLER_SECRET_TTL_MS = 30_000;

/** 基座给主助手插件（butler）的一次性明文领取服务名。 */
export const BUTLER_SECRET_SERVICE = 'butler:secret';

/** 三态：可用、已配置但解不开、未配置。 */
export const BUTLER_SECRET_STATES = ['available', 'undecryptable', 'unconfigured'] as const;
export type ButlerSecretState = (typeof BUTLER_SECRET_STATES)[number];

/** 与主助手 providers 配置里的服务商类型一致，不引用插件代码。 */
export const BUTLER_PROVIDER_TYPES = ['openai-compatible', 'anthropic'] as const;
export type ButlerProviderType = (typeof BUTLER_PROVIDER_TYPES)[number];

export interface ButlerSecretRefRequest {
  readonly secretRef: number;
}

export interface ButlerSecretSetRequest extends ButlerSecretRefRequest {
  readonly plaintext: string;
  readonly providerType: ButlerProviderType;
}

export interface ButlerSecretSetResult {
  readonly ok: true;
  readonly state: Extract<ButlerSecretState, 'available'>;
  readonly maskedTail: string;
  readonly updatedAt: number;
}

export interface ButlerSecretStatus {
  readonly state: ButlerSecretState;
  readonly maskedTail: string | null;
  readonly updatedAt: number | null;
}

export interface ButlerSecretClearResult {
  readonly ok: true;
  readonly state: Extract<ButlerSecretState, 'unconfigured'>;
}

export type ButlerSecretRevealResult =
  | {
      readonly ok: true;
      readonly plaintext: string;
      readonly providerType: ButlerProviderType;
    }
  | {
      readonly ok: false;
      readonly state: Extract<ButlerSecretState, 'unconfigured' | 'undecryptable'>;
    };

/** 外壳推给基座的一次性明文；nonce 只用一次，expiresAt 到期后失效。 */
export interface ButlerSecretPushRequest extends ButlerSecretRefRequest {
  readonly plaintext: string;
  readonly providerType: ButlerProviderType;
  readonly nonce: string;
  readonly expiresAt: number;
}

export interface ButlerSecretPushResult {
  readonly ok: true;
  readonly secretRef: number;
}

/** 基座插件领取明文时的失败类别，明文与失败原因分开，避免日志带出内容。 */
export const BUTLER_SECRET_TAKE_FAILURES = [
  'unconfigured',
  'undecryptable',
  'shell-unavailable',
  'nonce-invalid',
  'nonce-expired',
] as const;
export type ButlerSecretTakeFailure = (typeof BUTLER_SECRET_TAKE_FAILURES)[number];

export type ButlerSecretTakeResult =
  | {
      readonly ok: true;
      readonly plaintext: string;
      readonly providerType: ButlerProviderType;
    }
  | {
      readonly ok: false;
      readonly reason: ButlerSecretTakeFailure;
    };

/** 外壳没拿到明文时交给插件写状态的类别，不会带明文。 */
export interface ButlerSecretAskFailure {
  readonly state: Extract<
    ButlerSecretTakeFailure,
    'unconfigured' | 'undecryptable' | 'shell-unavailable'
  >;
  readonly message: string;
}

export interface ButlerAskRequest {
  readonly question: string;
  readonly secretRef: number;
  readonly providerType: ButlerProviderType;
  readonly provider?: string;
  readonly secretNonce?: string;
  readonly secretError?: ButlerSecretAskFailure;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

/** 掩码只暴露末尾最多 4 位，其余字符一律用圆点盖住。 */
export function maskSecret(plaintext: string): string {
  const tail = plaintext.slice(-4);
  return tail.length === plaintext.length ? '••••' : `••••${tail}`;
}

/** 三个通道统一收 `{ secretRef }`，避免把编号混在别的字段里。 */
export function parseButlerSecretRefRequest(value: unknown): ButlerSecretRefRequest | null {
  if (!isRecord(value) || !isPositiveInteger(value['secretRef'])) {
    return null;
  }
  return { secretRef: value['secretRef'] };
}

export function parseButlerSecretSetRequest(value: unknown): ButlerSecretSetRequest | null {
  if (!isRecord(value)) {
    return null;
  }
  const { secretRef, plaintext, providerType } = value;
  if (
    !isPositiveInteger(secretRef) ||
    typeof plaintext !== 'string' ||
    plaintext.length === 0 ||
    (providerType !== 'openai-compatible' && providerType !== 'anthropic')
  ) {
    return null;
  }
  return { secretRef, plaintext, providerType };
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** 基座 HTTP 路由的请求体守卫；明文只在请求体与进程内存里出现一次。 */
export function parseButlerSecretPushRequest(value: unknown): ButlerSecretPushRequest | null {
  if (!isRecord(value)) {
    return null;
  }
  const { secretRef, plaintext, providerType, nonce, expiresAt } = value;
  if (
    !isPositiveInteger(secretRef) ||
    typeof plaintext !== 'string' ||
    plaintext.length === 0 ||
    (providerType !== 'openai-compatible' && providerType !== 'anthropic') ||
    !isNonEmptyString(nonce) ||
    !isFiniteNumber(expiresAt)
  ) {
    return null;
  }
  return { secretRef, plaintext, providerType, nonce, expiresAt };
}

export function parseButlerSecretAskRequest(value: unknown): ButlerAskRequest | null {
  if (!isRecord(value) || !isNonEmptyString(value['question'])) {
    return null;
  }
  const secretRef = value['secretRef'];
  const providerType = value['providerType'];
  const provider = value['provider'];
  const secretNonce = value['secretNonce'];
  const secretError = value['secretError'];
  if (!isPositiveInteger(secretRef)) {
    return null;
  }
  if (providerType !== 'openai-compatible' && providerType !== 'anthropic') {
    return null;
  }
  if (provider !== undefined && typeof provider !== 'string') {
    return null;
  }
  if (secretNonce !== undefined && !isNonEmptyString(secretNonce)) {
    return null;
  }
  let parsedSecretError: ButlerSecretAskFailure | undefined;
  if (secretError !== undefined) {
    const message = isRecord(secretError) ? secretError['message'] : undefined;
    if (
      !isRecord(secretError) ||
      (secretError['state'] !== 'unconfigured' &&
        secretError['state'] !== 'undecryptable' &&
        secretError['state'] !== 'shell-unavailable') ||
      !isNonEmptyString(message)
    ) {
      return null;
    }
    parsedSecretError = {
      state: secretError['state'],
      message,
    };
  }
  return {
    question: value['question'],
    secretRef,
    providerType,
    ...(provider !== undefined ? { provider } : {}),
    ...(secretNonce !== undefined ? { secretNonce } : {}),
    ...(parsedSecretError !== undefined ? { secretError: parsedSecretError } : {}),
  };
}
