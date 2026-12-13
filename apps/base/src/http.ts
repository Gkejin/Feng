import { createServer, type Server, type ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import type {
  PluginManifest,
  SettingsDeclarationsView,
  SlotSource,
  UserPluginView,
} from '@feng/contracts';
import { APP_CSP, PLUGIN_RESOURCE_CSP, TOKEN_HEADER } from '@feng/contracts';
import type { AuditEntry } from './audit';
import type { ButlerSecretVault } from './butler-secret-vault';
import { handleButlerSecretRequest, isButlerSecretPath } from './butler-secret-routes';
import {
  handleFengModelLaunchRequest,
  isFengModelLaunchPath,
  type FengModelLaunchStore,
} from './feng-model-launch';
import { pluginCatalog, pluginClientEntries, resolvePluginClientFile } from './plugins-routes';
import {
  createConnectionRateLimiter,
  createRateLimiter,
  type ConnectionRateLimiter,
} from './rate-limit';
import {
  LOOPBACK_HOST,
  REQUEST_TIMEOUT_MS,
  assertLoopbackAddress,
  inspectRequestSource,
  isLoopbackAddress,
} from './request-guard';
import {
  handleSettingsRequest,
  isSettingsPath,
  type SettingsRouteOptions,
} from './settings-routes';
import { serveFile, serveStatic } from './static';
import { tokensMatch } from './token';
import { BASE_VERSION } from './version';

export { TOKEN_HEADER };
export type { SettingsRouteOptions } from './settings-routes';

/**
 * 关停前准备：经本机进程事件广播给插件，插件收手后回还在跑的派活会话数。
 * 事件名两边都写死，派活插件（.mjs）不依赖基座的 TypeScript 模块。
 */
export const SHUTDOWN_PREPARE_EVENT = 'shutdown/prepare';
export const SHUTDOWN_RUNNING_EVENT = 'shutdown/running';
/**
 * 等插件回准备关停帧的上限，落在关停总时限（shutdown.ts 的 SHUTDOWN_SETTLE_TIMEOUT_MS）之内。
 * 收齐在听的插件回帧就提前算，只有插件迟迟不回才等到这个上限；没有插件在听时一帧都不等。
 */
export const SHUTDOWN_PREPARE_REPLY_MS = 2000;

export interface ShutdownRunningPayload {
  readonly requestId?: string;
  readonly count: number;
}

function isShutdownRunningPayload(value: unknown): value is ShutdownRunningPayload {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Record<string, unknown>)['count'] === 'number'
  );
}

/**
 * 广播准备关停，等在听的插件都回了帧（或到上限）再给在跑的派活会话数。
 * 没人听准备关停事件就立刻返回 0，不拖慢关停；有 N 家听就等 N 帧，收齐提前算，
 * 回得慢或干脆不回则到 SHUTDOWN_PREPARE_REPLY_MS 为止，按此前收到的帧算。
 */
export function prepareForBaseShutdown(
  replyMs: number = SHUTDOWN_PREPARE_REPLY_MS,
): Promise<number> {
  const listeners = process.listenerCount(SHUTDOWN_PREPARE_EVENT);
  if (listeners === 0) {
    return Promise.resolve(0);
  }
  const requestId =
    String(process.pid) + '-' + String(Date.now()) + '-' + Math.random().toString(16).slice(2);
  const counts: number[] = [];
  return new Promise<number>((resolve) => {
    let done = false;
    const finish = (): void => {
      if (done) return;
      done = true;
      process.removeListener(SHUTDOWN_RUNNING_EVENT, onRunning);
      clearTimeout(timer);
      resolve(counts.reduce((sum, count) => sum + count, 0));
    };
    const onRunning = (payload: unknown): void => {
      if (
        isShutdownRunningPayload(payload) &&
        (payload.requestId === undefined || payload.requestId === requestId)
      ) {
        counts.push(payload.count);
        if (counts.length >= listeners) finish();
      }
    };
    // 先挂监听和定时器再广播：插件可能同步回帧，那时 onRunning 会立刻调到 finish。
    process.on(SHUTDOWN_RUNNING_EVENT, onRunning);
    const timer = setTimeout(finish, Math.max(0, replyMs));
    (process.emit as (event: string, payload: unknown) => boolean)(SHUTDOWN_PREPARE_EVENT, {
      requestId,
    });
  });
}

function nextShutdownRunningCount(waitMs: number): Promise<number | null> {
  return new Promise<number | null>((resolve) => {
    if (waitMs <= 0) {
      resolve(null);
      return;
    }
    let done = false;
    const finish = (value: number | null): void => {
      if (done) return;
      done = true;
      process.removeListener(SHUTDOWN_RUNNING_EVENT, onRunning);
      clearTimeout(timer);
      resolve(value);
    };
    const onRunning = (payload: unknown): void => {
      if (isShutdownRunningPayload(payload)) finish(Math.max(0, payload.count));
    };
    process.on(SHUTDOWN_RUNNING_EVENT, onRunning);
    const timer = setTimeout(() => finish(null), waitMs);
  });
}

/** 等在跑的会话结束；收到 0 或到点都返回，调用方照常往下关。 */
export async function waitForBaseShutdownIdle(timeoutMs: number, remaining = 0): Promise<boolean> {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  let count = remaining;
  while (count > 0) {
    const next = await nextShutdownRunningCount(deadline - Date.now());
    if (next === null) return false;
    count = next;
  }
  return true;
}

export interface PluginSource {
  readonly dir: string;
  /** 当前装着的（含数据文件夹里装着的），给 /plugins 装客户端用。 */
  list(): readonly PluginManifest[];
  /**
   * 这次启动档位下的全部内置插件（含关掉的），只给 /plugin-catalog 列目录用；
   * 不提供时退回 list()，行为照旧。
   */
  catalog?(): readonly PluginManifest[];
  /** 数据文件夹里的插件（风改自己）在哪个文件夹；不是这类插件给 undefined。 */
  userPluginDirOf?(pluginId: string): string | undefined;
  /** 数据文件夹里的插件和各自的状态，设置页列出来让用户决定装不装。 */
  userPlugins?(): readonly UserPluginView[];
}

export interface SettingsDeclarationsSource {
  list(): SettingsDeclarationsView;
}

export interface AuditSource {
  listByTask(taskId: string): readonly AuditEntry[];
  listAll(): readonly AuditEntry[];
}

export interface AvatarSource {
  get(kind: unknown, id: unknown): Record<string, unknown>;
  upsert(avatar: Record<string, unknown>): void;
}

export interface BaseServerOptions {
  /** 按连接限流，默认每连接每秒 30 次。 */
  readonly rateLimiter?: ConnectionRateLimiter;
  /** 单请求超时，默认 10 秒。 */
  readonly requestTimeoutMs?: number;
  /** 审批与闸门审计只读查询入口。 */
  readonly audit?: AuditSource;
  /** 插件设置分组与深链索引。 */
  readonly settingsDeclarations?: SettingsDeclarationsSource;
  /** M8 头像读取：没上传时返回默认图标名。 */
  readonly avatar?: AvatarSource;
  /** 管家一次性明文只存这个内存金库，不进磁盘与事件。 */
  readonly butlerSecretVault?: ButlerSecretVault;
  /** 风成员改用自己接入的模型时的启动配置，只放内存。 */
  readonly fengModelLaunch?: FengModelLaunchStore;
  /** 监听地址，默认 127.0.0.1；传非回环地址直接抛 AppError。 */
  readonly listenAddress?: string;
  /** 收到 POST /shutdown 后异步执行的关停回调；可变槽，填好之前不注册。 */
  readonly onShutdown?: () => void | Promise<void>;
}

function reject(response: ServerResponse, status: number, code: string): void {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify({ error: { code } }));
}

export function createBaseServer(
  token: string,
  staticRoot?: string,
  plugins?: PluginSource,
  settings?: SettingsRouteOptions,
  slots?: SlotSource,
  options: BaseServerOptions = {},
): Server {
  const limiter = options.rateLimiter ?? createConnectionRateLimiter();
  const butlerSecretLimiter = createRateLimiter();
  const timeoutMs = options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
  const server = createServer((request, response) => {
    // 来源逐请求校验：挡浏览器跨站与本机其他来源，先于口令判断，省得被拿来做口令探测。
    const source = inspectRequestSource(request);
    if (source === 'bad-host') {
      reject(response, 403, 'bad-host');
      return;
    }
    if (source === 'bad-origin') {
      reject(response, 403, 'bad-origin');
      return;
    }
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const pathname = url.pathname;
    if (!limiter.allow(request.socket)) {
      reject(response, 429, 'rate-limited');
      return;
    }
    // 口令比较走常量时间，长短与内容都不从耗时上漏。
    if (!tokensMatch(request.headers[TOKEN_HEADER], token)) {
      reject(response, 401, 'unauthorized');
      return;
    }
    response.setHeader('content-security-policy', APP_CSP);

    if (request.method === 'POST' && pathname === '/shutdown') {
      // 只收本机来的关停请求：监听本身绑 127.0.0.1，再核对 socket 对端，挡住代理转发。
      if (!isLoopbackAddress(request.socket.remoteAddress ?? '')) {
        reject(response, 403, 'bad-host');
        return;
      }
      if (typeof options.onShutdown !== 'function') {
        response.writeHead(404);
        response.end();
        return;
      }
      // 202 先回给壳，关停（可能等会话一分钟）异步走，免得请求超时把连接掐掉。
      response.writeHead(202);
      response.end();
      void options.onShutdown();
      return;
    }
    if (request.method === 'POST' && pathname === '/shutdown/prepare') {
      // 和 /shutdown 一样只认回环对端，挡住代理转发。
      if (!isLoopbackAddress(request.socket.remoteAddress ?? '')) {
        reject(response, 403, 'bad-host');
        return;
      }
      void prepareForBaseShutdown().then((runningSessions) => {
        response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        response.end(JSON.stringify({ runningSessions }));
      });
      return;
    }
    if (options.butlerSecretVault !== undefined && isButlerSecretPath(pathname)) {
      handleButlerSecretRequest(request, response, pathname, {
        vault: options.butlerSecretVault,
        token,
        rateLimiter: butlerSecretLimiter,
      });
      return;
    }
    if (options.fengModelLaunch !== undefined && isFengModelLaunchPath(pathname)) {
      handleFengModelLaunchRequest(request, response, options.fengModelLaunch);
      return;
    }
    if (settings !== undefined && isSettingsPath(pathname)) {
      handleSettingsRequest(request, response, pathname, settings);
      return;
    }
    if (pathname === '/audit' && options.audit !== undefined) {
      const taskId = url.searchParams.get('taskId');
      const rows = taskId === null ? options.audit.listAll() : options.audit.listByTask(taskId);
      response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify(rows));
      return;
    }
    if (pathname === '/avatar' && options.avatar !== undefined) {
      const kind = url.searchParams.get('kind') ?? '';
      const id = url.searchParams.get('id') ?? '';
      response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify(options.avatar.get(kind, id)));
      return;
    }
    if (pathname === '/settings/declarations' && options.settingsDeclarations !== undefined) {
      response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify(options.settingsDeclarations.list()));
      return;
    }
    if (pathname === '/version') {
      response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ version: BASE_VERSION }));
      return;
    }
    if (pathname === '/slots' && slots !== undefined) {
      response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify(slots.list()));
      return;
    }
    if (pathname === '/plugins' && plugins !== undefined) {
      response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify(pluginClientEntries(plugins.list())));
      return;
    }
    if (pathname === '/plugin-catalog' && plugins !== undefined) {
      const loaded = plugins.list();
      const all = plugins.catalog?.() ?? loaded;
      const known = new Set(all.map((manifest) => manifest.id));
      // 数据文件夹里的用户插件照原来的处理：装着的那份仍在目录里，没装的不由这份清单管。
      const catalogManifests = [...all, ...loaded.filter((manifest) => !known.has(manifest.id))];
      response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      response.end(
        JSON.stringify(
          pluginCatalog(catalogManifests, new Set(loaded.map((manifest) => manifest.id))),
        ),
      );
      return;
    }
    if (pathname === '/user-plugins' && plugins?.userPlugins !== undefined) {
      response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify(plugins.userPlugins()));
      return;
    }
    if (pathname.startsWith('/plugins/') && plugins !== undefined) {
      response.setHeader('content-security-policy', PLUGIN_RESOURCE_CSP);
      const filePath = resolvePluginClientFile(plugins.dir, pathname, {
        allowSourceFallback: process.env['FENG_ALLOW_SOURCE_CLIENT'] === '1',
        ...(plugins.userPluginDirOf === undefined
          ? {}
          : { userPluginDirOf: (pluginId: string) => plugins.userPluginDirOf?.(pluginId) }),
      });
      if (filePath === null) {
        response.writeHead(400);
        response.end();
        return;
      }
      void serveFile(request, response, filePath);
      return;
    }
    if (staticRoot === undefined) {
      response.writeHead(404);
      response.end();
      return;
    }
    void serveStatic(request, response, staticRoot);
  });

  // 单个请求最多 10 秒：请求没收完、或连接挂在那不吭声，都直接断开。
  server.requestTimeout = timeoutMs;
  server.headersTimeout = timeoutMs;
  server.timeout = timeoutMs;
  server.on('timeout', (socket: Socket) => {
    socket.destroy();
  });
  return server;
}

export async function startBaseServer(
  token: string,
  staticRoot?: string,
  plugins?: PluginSource,
  settings?: SettingsRouteOptions,
  slots?: SlotSource,
  options: BaseServerOptions = {},
): Promise<{ server: Server; port: number; address: string }> {
  // 先卡地址再建服务：非法地址在这里抛 AppError，端口一次都不会开。
  const listenAddress = assertLoopbackAddress(
    options.listenAddress ?? LOOPBACK_HOST,
    'base-listen-not-loopback',
    '基座 HTTP 服务',
  );
  const server = createBaseServer(token, staticRoot, plugins, settings, slots, options);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, listenAddress, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('基座监听地址不可用');
  }
  return { server, port: address.port, address: address.address };
}
