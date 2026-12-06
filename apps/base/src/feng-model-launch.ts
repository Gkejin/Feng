import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  FENG_MODEL_LAUNCH_PATH,
  parseFengModelLaunch,
  parseFengModelLaunchRole,
  type FengModelLaunch,
  type FengModelLaunchRole,
} from '@feng/contracts';
import { BODY_TOO_LARGE, readJsonObject } from './request-guard';

/**
 * 风这个成员改用用户自己接入的模型时，启动它要的那份配置（含明文密钥）。
 * 只放基座内存，不落盘、不进事件和日志；外壳在用户选好模型或改密钥后推一份，没选就清掉。
 */
export interface FengModelLaunchStore {
  /** 不给位就是风这个成员那一位。 */
  get(role?: FengModelLaunchRole): FengModelLaunch | null;
  set(launch: FengModelLaunch | null, role?: FengModelLaunchRole): void;
}

export function createFengModelLaunchStore(): FengModelLaunchStore {
  const current = new Map<FengModelLaunchRole, FengModelLaunch>();
  return {
    get: (role = 'feng') => current.get(role) ?? null,
    set: (launch, role = 'feng') => {
      if (launch === null) current.delete(role);
      else current.set(role, launch);
    },
  };
}

/** 地址里 ?role= 指的那一位；认不出是 null。 */
function roleOf(request: IncomingMessage): FengModelLaunchRole | null {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1');
  return parseFengModelLaunchRole(url.searchParams.get('role'));
}

export function isFengModelLaunchPath(pathname: string): boolean {
  return pathname === FENG_MODEL_LAUNCH_PATH;
}

function send(response: ServerResponse, status: number, payload: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(payload));
}

/** 来源、令牌和限流在基座总入口已经查过；这里只认 PUT 存、DELETE 清，回复里从不带密钥。 */
export function handleFengModelLaunchRequest(
  request: IncomingMessage,
  response: ServerResponse,
  store: FengModelLaunchStore,
): void {
  const role = roleOf(request);
  if (role === null) {
    send(response, 400, {
      error: { code: 'bad-request', message: '没有这一位：role 只认 feng、butler' },
    });
    return;
  }
  if (request.method === 'DELETE') {
    store.set(null, role);
    send(response, 200, { ok: true });
    return;
  }
  if (request.method !== 'PUT') {
    send(response, 405, {
      error: { code: 'method-not-allowed', message: '模型启动配置只支持 PUT 和 DELETE' },
    });
    return;
  }
  void receive(request, response, store, role);
}

async function receive(
  request: IncomingMessage,
  response: ServerResponse,
  store: FengModelLaunchStore,
  role: FengModelLaunchRole,
): Promise<void> {
  const body = await readJsonObject(request);
  if (body === BODY_TOO_LARGE) {
    send(response, 413, { error: { code: 'body-too-large', message: '请求体太大' } });
    return;
  }
  const launch = body === null ? null : parseFengModelLaunch(body);
  if (launch === null) {
    send(response, 400, { error: { code: 'bad-request', message: '模型启动配置格式不对' } });
    return;
  }
  store.set(launch, role);
  send(response, 200, { ok: true });
}
