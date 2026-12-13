export const BRIDGE_METHODS = ['ui.ready', 'ui.resize', 'ui.releaseFocus', 'ui.action'] as const;
export type BridgeMethod = (typeof BRIDGE_METHODS)[number];
export const MAX_BRIDGE_BYTES = 64 * 1024;

export interface BridgeRequest {
  readonly id: string;
  /** sandbox 帧的 origin 是 "null"，逐帧 nonce 才是真正的身份凭据。 */
  readonly nonce: string;
  readonly method: BridgeMethod;
  readonly params: Record<string, unknown>;
}

export interface BridgeError {
  readonly code: string;
  readonly message: string;
}

export interface BridgeReply {
  readonly id: string;
  readonly ok: boolean;
  readonly data?: unknown;
  readonly error?: BridgeError;
}

const ID_PATTERN = /^[\w-]+$/;
const PLUGIN_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function pluginBridgeOrigin(pluginId: string): string | null {
  return PLUGIN_ID_PATTERN.test(pluginId) ? `plugin://${pluginId}` : null;
}

export function isTrustedBridgeSource(
  eventSource: unknown,
  eventOrigin: string,
  contentWindow: unknown,
  pluginId: string,
  nonce: string,
  expectedNonce: string,
): boolean {
  return (
    eventSource === contentWindow &&
    nonce !== '' &&
    nonce === expectedNonce &&
    (eventOrigin === pluginBridgeOrigin(pluginId) || eventOrigin === 'null') &&
    eventOrigin !== '*'
  );
}

export function parseBridgeRequest(
  value: unknown,
  maxBytes = MAX_BRIDGE_BYTES,
): BridgeRequest | null {
  if (!isRecord(value)) {
    return null;
  }
  const { id, nonce, method, params } = value;
  if (
    typeof id !== 'string' ||
    id === '' ||
    !ID_PATTERN.test(id) ||
    typeof nonce !== 'string' ||
    nonce === '' ||
    typeof method !== 'string' ||
    !BRIDGE_METHODS.includes(method as BridgeMethod) ||
    !isRecord(params)
  ) {
    return null;
  }
  try {
    if (new TextEncoder().encode(JSON.stringify(value)).length > maxBytes) {
      return null;
    }
  } catch {
    return null;
  }
  return { id, nonce, method: method as BridgeMethod, params };
}

export function buildBridgeReply(
  id: string,
  ok: boolean,
  data?: unknown,
  code?: string,
  message?: string,
): BridgeReply {
  if (!ok) {
    return {
      id,
      ok: false,
      error: { code: code ?? 'bridge-failed', message: message ?? '插件桥调用失败' },
    };
  }
  return data === undefined ? { id, ok: true } : { id, ok: true, data };
}
