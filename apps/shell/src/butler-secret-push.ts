import {
  BUTLER_SECRET_PUSH_PATH,
  TOKEN_HEADER,
  type ButlerSecretPushRequest,
} from '@feng/contracts';

type FetchLike = typeof globalThis.fetch;

export interface ButlerSecretPushClientOptions {
  readonly fetch?: FetchLike;
  readonly timeoutMs?: number;
}

export type ButlerSecretPushOutcome =
  { readonly ok: true } | { readonly ok: false; readonly reason: 'shell-unavailable' };

/** 外壳把一次性明文推给基座；失败只回类别，不把明文丢进日志或错误对象。 */
export function createButlerSecretPushClient(
  options: ButlerSecretPushClientOptions = {},
): (
  port: number,
  token: string,
  request: ButlerSecretPushRequest,
) => Promise<ButlerSecretPushOutcome> {
  const fetchFn = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 3000;
  return async (port, token, request) => {
    try {
      const response = await fetchFn(`http://127.0.0.1:${port}${BUTLER_SECRET_PUSH_PATH}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [TOKEN_HEADER]: token,
        },
        body: JSON.stringify(request),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        return { ok: false, reason: 'shell-unavailable' };
      }
      return { ok: true };
    } catch {
      return { ok: false, reason: 'shell-unavailable' };
    }
  };
}
