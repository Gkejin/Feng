/**
 * 独立调试用的「假风」：模拟风给插件的 ctx（on / emit / fs）和外壳的模型代发。
 * 只给测试和单独试用环境用；装进风以后，这些都由风自己提供。
 *
 * 模型服务从环境变量读（密钥只在这个 Node 进程里，不会发给界面，也不写文件）：
 *   NOVEL_DEV_TYPE      openai-compatible（默认）或 anthropic
 *   NOVEL_DEV_BASE_URL  例如 https://api.deepseek.com
 *   NOVEL_DEV_API_KEY   密钥；不填就当免密服务（本机模型），由插件直连
 *   NOVEL_DEV_MODELS    逗号分隔的模型名
 */
import { mkdir, readFile, readdir, rename, rm, writeFile, access } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { FengCtx, ScopedFsLike } from '../src/feng/server.ts';

export function nodeScopedFs(): ScopedFsLike {
  return {
    readText: (p) => readFile(p, 'utf8'),
    async writeTextAtomic(p, text) {
      await mkdir(dirname(p), { recursive: true });
      const tmp = `${p}.${randomUUID()}.tmp`;
      await writeFile(tmp, text, 'utf8');
      await rename(tmp, p);
    },
    list: (p) => readdir(p),
    async exists(p) {
      try {
        await access(p);
        return true;
      } catch {
        return false;
      }
    },
    async mkdir(p, o) {
      await mkdir(p, { recursive: o?.recursive ?? true });
    },
    async remove(p, o) {
      await rm(p, { recursive: o?.recursive ?? true, force: o?.force ?? false });
    },
  };
}

export interface FakeCtx extends FengCtx {
  /** 收到的所有 emit，测试看。 */
  emitted: { type: string; payload: unknown }[];
  /** 模拟界面发命令。 */
  send(type: string, payload: unknown): void;
  /** 订阅插件发出的事件（模拟界面收）。 */
  watch(listener: (type: string, payload: unknown) => void): () => void;
}

export function createFakeCtx(extra: Record<string, unknown> = {}, fs?: ScopedFsLike): FakeCtx {
  const listeners = new Map<string, Set<(p: unknown) => void>>();
  const watchers = new Set<(type: string, payload: unknown) => void>();
  const emitted: { type: string; payload: unknown }[] = [];
  const ctx: FakeCtx = {
    ...extra,
    emitted,
    on(type, listener) {
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
      return () => set.delete(listener);
    },
    emit(type, payload) {
      emitted.push({ type, payload });
      for (const l of listeners.get(type) ?? []) l(payload);
      for (const w of watchers) w(type, payload);
    },
    send(type, payload) {
      for (const l of listeners.get(type) ?? []) l(payload);
    },
    watch(listener) {
      watchers.add(listener);
      return () => watchers.delete(listener);
    },
  };
  if (fs) ctx.fs = () => fs;
  return ctx;
}

export interface DevService {
  id: string;
  name: string;
  type: 'openai-compatible' | 'anthropic';
  baseUrl: string;
  models: string[];
  apiKey: string;
}

export function devServiceFromEnv(env: NodeJS.ProcessEnv = process.env): DevService | null {
  const baseUrl = (env['NOVEL_DEV_BASE_URL'] ?? '').trim().replace(/\/+$/u, '');
  if (!baseUrl) return null;
  const type = env['NOVEL_DEV_TYPE'] === 'anthropic' ? 'anthropic' : 'openai-compatible';
  return {
    id: 'dev',
    name: '调试用服务',
    type,
    baseUrl: type === 'anthropic' ? baseUrl.replace(/\/v1$/u, '') : baseUrl,
    models: (env['NOVEL_DEV_MODELS'] ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    apiKey: env['NOVEL_DEV_API_KEY'] ?? '',
  };
}

/** model-services 插件 list() 回包的样子（不带密钥）。 */
export function devModelServices(svc: DevService | null) {
  return {
    list() {
      if (!svc) return Promise.resolve({ services: [], problems: [], keys: {} });
      return Promise.resolve({
        services: [
          {
            id: svc.id,
            name: svc.name,
            type: svc.type,
            baseUrl: svc.baseUrl,
            models: svc.models,
            secretRef: svc.apiKey ? 1 : 0,
            enabled: true,
          },
        ],
        problems: [],
        keys: {
          [svc.id]: svc.apiKey
            ? { state: 'set', maskedTail: '' }
            : { state: 'optional', maskedTail: '' },
        },
      });
    },
  };
}

/** 模拟外壳的 modelServicesCall：补地址和鉴权头，非流式，30 秒上限。 */
export function devAskHost(svc: DevService | null, timeoutMs = 30_000) {
  return async (op: string, args: Record<string, unknown>): Promise<unknown> => {
    if (op !== 'modelServicesCall') throw new Error(`调试环境不支持 ${op}`);
    if (!svc || args['serviceId'] !== svc.id) return { ok: false, reason: '设置里没有这项服务' };
    const path = String(args['path']);
    const url =
      svc.type === 'anthropic' && path === '/messages'
        ? `${svc.baseUrl}/v1/messages`
        : `${svc.baseUrl}${path}`;
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (svc.type === 'anthropic') {
      headers['x-api-key'] = svc.apiKey;
      headers['anthropic-version'] = '2023-06-01';
    } else if (svc.apiKey) {
      headers['authorization'] = `Bearer ${svc.apiKey}`;
    }
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(args['body']),
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await res.text();
      if (!res.ok) return { ok: false, reason: `服务商返回了 ${res.status}，没取到回话` };
      let body: unknown = text;
      try {
        body = JSON.parse(text);
      } catch {
        // 原样给
      }
      return { ok: true, status: res.status, body };
    } catch {
      return { ok: false, reason: '连不上这个服务，检查网络或服务地址' };
    }
  };
}
