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
}

export interface ButlerSecretVaultOptions {
  readonly now?: () => number;
  /** 一次最多同时保留多少份待领取明文，防止异常调用堆内存。 */
  readonly maxPending?: number;
}

export interface ButlerSecretVault {
  publish(
    request: ButlerSecretPushRequest,
  ):
    ButlerSecretPushResult | { readonly ok: false; readonly reason: 'invalid-request' | 'expired' };
  take(nonce: string): ButlerSecretTakeResult;
  /** 只给单测看待领取条数，不暴露明文或随机数。 */
  pendingCount(): number;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function isProviderType(value: unknown): value is ButlerProviderType {
  return BUTLER_PROVIDER_TYPES.some((item) => item === value);
}

/** 明文只在基座进程内存里活到插件领走那一刻；领走即删，不写日志、不落盘、不进事件。 */
export function createButlerSecretVault(options: ButlerSecretVaultOptions = {}): ButlerSecretVault {
  const now = options.now ?? (() => Date.now());
  const maxPending = options.maxPending ?? 64;
  const pending = new Map<string, VaultEntry>();

  function purgeExpired(at: number): void {
    for (const [key, entry] of pending) {
      if (entry.expiresAt <= at) {
        pending.delete(key);
      }
    }
  }

  return {
    publish(request) {
      const at = now();
      purgeExpired(at);
      if (
        !isPositiveInteger(request.secretRef) ||
        typeof request.plaintext !== 'string' ||
        request.plaintext.length === 0 ||
        !isProviderType(request.providerType) ||
        typeof request.nonce !== 'string' ||
        request.nonce.trim() === '' ||
        !Number.isFinite(request.expiresAt)
      ) {
        return { ok: false, reason: 'invalid-request' };
      }
      if (request.expiresAt <= at) {
        return { ok: false, reason: 'expired' };
      }
      pending.set(request.nonce, {
        plaintext: request.plaintext,
        providerType: request.providerType,
        secretRef: request.secretRef,
        expiresAt: request.expiresAt,
        createdAt: at,
      });
      if (pending.size > maxPending) {
        const oldest = [...pending.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt)[0];
        if (oldest !== undefined) {
          pending.delete(oldest[0]);
        }
      }
      return { ok: true, secretRef: request.secretRef };
    },
    take(nonce) {
      const at = now();
      const entry = pending.get(nonce);
      if (entry === undefined) {
        return { ok: false, reason: 'nonce-invalid' };
      }
      pending.delete(nonce);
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
