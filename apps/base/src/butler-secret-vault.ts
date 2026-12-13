import {
  BUTLER_PROVIDER_TYPES,
  type ButlerProviderType,
  type ButlerSecretPushRequest,
  type ButlerSecretPushResult,
  type ButlerSecretTakeResult,
} from '@feng/contracts';

interface VaultEntry {
  readonly plaintext: string;
  readonly providerType: ButlerProviderType;
  readonly secretRef: number;
  readonly expiresAt: number;
  readonly createdAt: number;
  /** 这条明文只允许发布时记下的插件领；别的插件拿到 nonce 也取不到。 */
  readonly targetPluginId: string;
}

export interface ButlerSecretVaultOptions {
  readonly now?: () => number;
  /** 一次最多同时保留多少份待领取明文，防止异常调用堆内存。 */
  readonly maxPending?: number;
}

export type ButlerSecretPublishFailure = 'invalid-request' | 'expired' | 'duplicate-nonce';

export interface ButlerSecretVault {
  publish(
    request: ButlerSecretPushRequest,
    targetPluginId?: string,
  ): ButlerSecretPushResult | { readonly ok: false; readonly reason: ButlerSecretPublishFailure };
  /** 调用方插件 id 必须与发布时记下的目标一致，否则不返回明文也不消费条目。 */
  take(nonce: string, callerPluginId: string): ButlerSecretTakeResult;
  /** 只给单测看待领取条数，不暴露明文或随机数。 */
  pendingCount(): number;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function isProviderType(value: unknown): value is ButlerProviderType {
  return BUTLER_PROVIDER_TYPES.some((item) => item === value);
}

/** nonce 只用 URL 安全字符，长度 16–128，挡住注入与超长键。 */
const NONCE_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

/** 发布方没点名时，明文只给管家插件。 */
export const DEFAULT_BUTLER_SECRET_TARGET = 'butler';

/** 明文只在基座进程内存里活到插件领走那一刻；领走即删，不写日志、不落盘、不进事件。 */
export function createButlerSecretVault(options: ButlerSecretVaultOptions = {}): ButlerSecretVault {
  const now = options.now ?? (() => Date.now());
  const maxPending = options.maxPending ?? 64;
  const pending = new Map<string, VaultEntry>();
  /** 每条待领明文各带一个到点清理的定时器；领走或淘汰时一并撤掉。 */
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  function clearTimer(nonce: string): void {
    const timer = timers.get(nonce);
    if (timer !== undefined) {
      clearTimeout(timer);
      timers.delete(nonce);
    }
  }

  function removeEntry(nonce: string): void {
    pending.delete(nonce);
    clearTimer(nonce);
  }

  function purgeExpired(at: number): void {
    for (const [key, entry] of pending) {
      if (entry.expiresAt <= at) {
        removeEntry(key);
      }
    }
  }

  function scheduleExpiry(nonce: string, expiresAt: number, at: number): void {
    const timer = setTimeout(
      () => {
        timers.delete(nonce);
        pending.delete(nonce);
      },
      Math.max(0, expiresAt - at),
    );
    timer.unref();
    timers.set(nonce, timer);
  }

  return {
    publish(request, targetPluginId = DEFAULT_BUTLER_SECRET_TARGET) {
      const at = now();
      purgeExpired(at);
      if (
        !isPositiveInteger(request.secretRef) ||
        typeof request.plaintext !== 'string' ||
        request.plaintext.length === 0 ||
        !isProviderType(request.providerType) ||
        typeof request.nonce !== 'string' ||
        !NONCE_PATTERN.test(request.nonce) ||
        !Number.isFinite(request.expiresAt)
      ) {
        return { ok: false, reason: 'invalid-request' };
      }
      if (request.expiresAt <= at) {
        return { ok: false, reason: 'expired' };
      }
      if (pending.has(request.nonce)) {
        return { ok: false, reason: 'duplicate-nonce' };
      }
      const entry: VaultEntry = {
        plaintext: request.plaintext,
        providerType: request.providerType,
        secretRef: request.secretRef,
        expiresAt: request.expiresAt,
        createdAt: at,
        targetPluginId,
      };
      pending.set(request.nonce, entry);
      scheduleExpiry(request.nonce, request.expiresAt, at);
      if (pending.size > maxPending) {
        const oldest = [...pending.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt)[0];
        if (oldest !== undefined) {
          removeEntry(oldest[0]);
        }
      }
      return { ok: true, secretRef: request.secretRef };
    },
    take(nonce, callerPluginId) {
      const at = now();
      const entry = pending.get(nonce);
      if (entry === undefined) {
        return { ok: false, reason: 'nonce-invalid' };
      }
      // 不是目标插件：不返回明文，也不消费，留给真正的管家领。
      if (callerPluginId !== entry.targetPluginId) {
        return { ok: false, reason: 'nonce-invalid' };
      }
      removeEntry(nonce);
      if (entry.expiresAt <= at) {
        return { ok: false, reason: 'nonce-expired' };
      }
      return { ok: true, plaintext: entry.plaintext, providerType: entry.providerType };
    },
    pendingCount() {
      purgeExpired(now());
      return pending.size;
    },
  };
}
