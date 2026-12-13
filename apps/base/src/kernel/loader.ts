import { existsSync, mkdirSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Context } from '@deepseek-ai/cordis';
import type {
  Disposable,
  PluginHost,
  PluginHmrEvent,
  PluginLoadedEvent,
  PluginManifest,
  PluginUnloadedEvent,
} from '@feng/contracts';
import {
  parsePluginManifest,
  PLUGIN_LOADED_EVENT,
  PLUGIN_UNLOADED_EVENT,
  PROTECTED_PLUGIN_IDS,
} from '@feng/contracts';
import {
  createPluginCapabilities,
  resolveReadonlyPaths,
  type PluginCapabilities,
} from './capabilities';
import { createInProcessPluginHost } from './plugin-host';
import { log as baseLog } from '../log';
import type { SlotService } from './services';
import type { PluginResources, ResourceCounts } from './resource-ledger';
import { CONTEXT_BUILTIN_SERVICES } from './services';
import { HOST_RETRY_START_TIMEOUT_MS, isPluginStartTimeout, withTimeout } from './with-timeout';

declare module '@deepseek-ai/cordis' {
  interface Events {
    'plugin/loaded'(event: PluginLoadedEvent): void;
    'plugin/unloaded'(event: PluginUnloadedEvent): void;
    'plugin/hmr'(event: PluginHmrEvent): void;
  }
}

export interface LoadedPlugin {
  readonly manifest: PluginManifest;
  /**
   * 后端宿主。只有界面的插件（清单里没写 server）不起后端，这里为 null；
   * 它仍进已装清单，界面入口才按清单露给界面。
   */
  readonly host: PluginHost | null;
  /** 卸载失败后仍留在已装列表里，标出来便于界面提示和重试。 */
  unloadFailed?: boolean;
  dispose(): Promise<void>;
}

export interface PluginStatusFailure {
  readonly id: string;
  readonly reason: string;
  readonly at: number;
  readonly retried: boolean;
}

export interface PluginStatusSnapshot {
  readonly failures: readonly PluginStatusFailure[];
  readonly plugins: readonly string[];
}

export const BASE_PLUGIN_STATUS_SERVICE = 'base:plugin-status';

export interface PluginLoader {
  readonly loaded: readonly LoadedPlugin[];
  /** 上一次 loadAll 里每个插件装了多少毫秒，按装的先后；查启动慢在哪用。 */
  readonly loadTimings: readonly { readonly id: string; readonly ms: number }[];
  loadAll(manifests: readonly PluginManifest[]): Promise<LoadedPlugin[]>;
  load(manifests: readonly PluginManifest[], pluginId: string): Promise<LoadedPlugin | null>;
  reload(manifests: readonly PluginManifest[], pluginId: string): Promise<LoadedPlugin | null>;
  unload(pluginId: string, reason: string): Promise<boolean>;
  unloadAll(reason: string): Promise<void>;
  /**
   * 要不要盯源码改动热重载：只有装源码的开发版为 true。打包版装的是 build/bundle 里的产物，
   * 改源码不该动到跑着的产物，由接线处据此决定起不起热重载。
   */
  readonly hotReload: boolean;
  /** 运行中替换停用清单；受保护插件会被忽略。 */
  setDisabledPluginIds(pluginIds: readonly string[]): void;
  /** 查某个插件当前还挂着几项内核代管的资源。 */
  resourceCounts(pluginId: string): Promise<ResourceCounts | null>;
  readonly startupFailures: readonly PluginStatusFailure[];
  readonly status: PluginStatusSnapshot;
  /** 读基座登记的状态服务：体检等插件经 ctx.reflect 能直接拿到这份只读快照。 */
  readonly statusService: () => PluginStatusSnapshot;
  /** 别的服务也可以登记状态口，体检按名字找；这里只暴露注册能力。 */
  registerStatusProvider(name: string, read: () => unknown): Disposable;
}

export interface HostFactoryOptions {
  readonly pluginId: string;
  readonly ctx: Context;
  readonly inject: readonly string[];
  readonly provide: readonly string[];
  readonly slots: SlotService;
  readonly pluginDir: string;
  readonly serverEntry: string;
  readonly dataDir: string;
  /** 清单展开后的只读路径；宿主据此补一份同进程能力。 */
  readonly readonlyAllow?: readonly string[];
  /** 本插件一套的收窄能力，由 loader 按 pluginId / 目录组装好再交给宿主。 */
  readonly capabilities: PluginCapabilities;
  readonly apply: (ctx: Context, resources: PluginResources) => unknown;
  readonly log: (message: string) => void;
  /** 首装超时后的整批重试给宿主的单次预算，默认 30 秒。 */
  readonly startTimeoutMs?: number;
}

export interface LoaderOptions {
  readonly ctx: Context;
  readonly pluginsDir: string;
  /**
   * 插件在哪个文件夹：默认是 pluginsDir 下同名的那个；数据文件夹里的插件（风改自己）不在程序里，
   * 由基座按编号告诉 loader 去哪找。
   */
  readonly pluginDirOf?: (pluginId: string) => string;
  readonly slots: SlotService;
  /** 插件运行数据根目录：由窗口壳算好、随启动参数传到基座，再按插件编号分下去。 */
  readonly pluginDataDir: string;
  /**
   * 打包版插件产物的根目录（scripts/build-servers.mjs 写出的 build/bundle/）。
   * 给了、且 <bundleRoot>/plugins/<id>/server/index.mjs 在，就装这份打好的单文件；没给或这个插件没有产物时，
   * 照旧装插件目录里的源码入口。开发版不传，行为一点不变。
   */
  readonly bundleRoot?: string;
  readonly log?: (message: string) => void;
  /** 正式停用清单里的插件编号；受保护的基础插件会被忽略。 */
  readonly disabledPluginIds?: readonly string[];
  /** 插入点：M4 换成每插件一个进程时只替这里，其余代码不动。 */
  readonly hostFactory?: (options: HostFactoryOptions) => PluginHost;
  /** 超时插件整批重装时给宿主的单次预算。 */
  readonly retryStartTimeoutMs?: number;
}

function splitRequires(requires: readonly string[]): {
  readonly gated: readonly string[];
  readonly builtin: readonly string[];
} {
  const gated: string[] = [];
  const builtin: string[] = [];
  for (const name of requires) {
    if (CONTEXT_BUILTIN_SERVICES.includes(name)) {
      builtin.push(name);
    } else {
      gated.push(name);
    }
  }
  return { gated, builtin };
}

function isServiceProvided(ctx: Context, name: string): boolean {
  return ctx.reflect.props[name]?.type === 'service';
}

/**
 * 装载顺序：提供服务的插件排在要这个服务的插件前面。清单 provides 里的名字前面加上插件编号就是
 * 服务名（member-registry 的 provides: ['registry'] 对应 member-registry:registry）。
 * 没有依赖关系的插件保持目录顺序；成环、或要的服务没人提供时也保持原顺序，照旧在装载时报缺服务。
 */
export function orderByDependencies(manifests: readonly PluginManifest[]): PluginManifest[] {
  const providerOf = new Map<string, PluginManifest>();
  for (const manifest of manifests) {
    for (const name of manifest.provides) {
      providerOf.set(`${manifest.id}:${name}`, manifest);
    }
  }
  const ordered: PluginManifest[] = [];
  const seen = new Set<string>();
  const visit = (manifest: PluginManifest): void => {
    if (seen.has(manifest.id)) {
      return;
    }
    seen.add(manifest.id);
    for (const service of [...manifest.requires, ...(manifest.optional ?? [])]) {
      const provider = providerOf.get(service);
      if (provider !== undefined) {
        visit(provider);
      }
    }
    ordered.push(manifest);
  };
  for (const manifest of manifests) {
    visit(manifest);
  }
  return ordered;
}

/**
 * 握手前必须装好的插件：外壳起窗与首屏要用的基础插件（和安全模式同一组），再加任务中心、派活、模型服务。
 * dispatch 硬依赖 member-registry，由 splitStartupPlugins 的依赖闭包自动补进来，不写死在这里。
 * 定时任务也要先装：右栏和定时任务中心一打开就问它要清单，装晚了那一问会落空。
 */
export const HANDSHAKE_REQUIRED_PLUGIN_IDS: readonly string[] = Object.freeze([
  'settings',
  'ui-frame',
  'health',
  'butler',
  'task-board',
  'dispatch',
  'schedule',
  'model-services',
]);

interface ManifestWithStartup extends PluginManifest {
  readonly startup?: 'eager';
}

export interface StartupPluginGroups {
  readonly eager: PluginManifest[];
  readonly deferred: PluginManifest[];
}

/** startup: 'eager' 或白名单里的算必需；再把必需插件硬依赖的提供方一起拉进必需组。 */
export function splitStartupPlugins(manifests: readonly PluginManifest[]): StartupPluginGroups {
  const byId = new Map(manifests.map((manifest) => [manifest.id, manifest]));
  const providerOf = new Map<string, string>();
  for (const manifest of manifests) {
    for (const name of manifest.provides) {
      providerOf.set(`${manifest.id}:${name}`, manifest.id);
    }
  }
  const eagerIds = new Set<string>();
  const pending: string[] = [];
  for (const manifest of manifests) {
    const marked = (manifest as ManifestWithStartup).startup === 'eager';
    if (marked || HANDSHAKE_REQUIRED_PLUGIN_IDS.includes(manifest.id)) {
      pending.push(manifest.id);
    }
  }
  while (pending.length > 0) {
    const id = pending.pop();
    if (id === undefined || eagerIds.has(id)) {
      continue;
    }
    eagerIds.add(id);
    const manifest = byId.get(id);
    if (manifest === undefined) {
      continue;
    }
    for (const service of manifest.requires) {
      const providerId = providerOf.get(service);
      if (providerId !== undefined && !eagerIds.has(providerId)) {
        pending.push(providerId);
      }
    }
  }
  const ordered = orderByDependencies(manifests);
  return {
    eager: ordered.filter((manifest) => eagerIds.has(manifest.id)),
    deferred: ordered.filter((manifest) => !eagerIds.has(manifest.id)),
  };
}

export interface DeferredLoadCallbacks {
  /** 延后组装完：把新装上的插件补进已装清单，通知界面。 */
  readonly onLoaded?: () => void;
  /** 整批装载本身炸了才走这里；单个插件失败由 loader 自己记日志、不影响别的。 */
  readonly onError?: (error: unknown) => void;
}

/** 握手之后再装延后组：setImmediate 让握手消息先发出去，慢插件不挡壳起窗。 */
export function scheduleDeferredPlugins(
  loader: PluginLoader,
  manifests: readonly PluginManifest[],
  callbacks: DeferredLoadCallbacks = {},
): void {
  setImmediate(() => {
    void loader.loadAll(manifests).then(
      () => callbacks.onLoaded?.(),
      (error: unknown) => callbacks.onError?.(error),
    );
  });
}

/** parsePluginManifest 只回 null；这里补一句人能看懂的原因，供基座写日志。 */
function manifestIssue(raw: unknown): string {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return '没有 fengApp 字段，或字段不是对象';
  }
  const record = raw as Record<string, unknown>;
  const nonEmpty = (value: unknown): boolean => typeof value === 'string' && value.trim() !== '';
  const stringArray = (value: unknown): boolean =>
    Array.isArray(value) && value.every((item) => typeof item === 'string');
  const checks: readonly (readonly [string, boolean])[] = [
    ['id', nonEmpty(record['id'])],
    ['title', nonEmpty(record['title'])],
    [
      'server',
      record['server'] === undefined || record['server'] === '' || nonEmpty(record['server']),
    ],
    [
      'client',
      record['client'] === undefined || record['client'] === '' || nonEmpty(record['client']),
    ],
    ['provides', stringArray(record['provides'])],
    ['requires', stringArray(record['requires'])],
    ['optional', record['optional'] === undefined || stringArray(record['optional'])],
    ['slots', stringArray(record['slots'])],
    ['permissions', stringArray(record['permissions'])],
    [
      'dispatchCommands',
      record['dispatchCommands'] === undefined || stringArray(record['dispatchCommands']),
    ],
    [
      'readonlyPaths',
      record['readonlyPaths'] === undefined || stringArray(record['readonlyPaths']),
    ],
    ['panels', record['panels'] === undefined || Array.isArray(record['panels'])],
  ];
  const bad = checks.find(([, ok]) => !ok);
  return bad === undefined ? 'fengApp 字段不合格' : `${bad[0]} 字段不对`;
}

async function readManifest(
  dir: string,
  pluginId: string,
  onInvalid: (pluginId: string, reason: string) => void,
): Promise<PluginManifest | null> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as unknown;
  } catch {
    onInvalid(pluginId, 'package.json 不是合法 JSON');
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) {
    onInvalid(pluginId, 'package.json 顶层不是对象');
    return null;
  }
  const raw = (parsed as Record<string, unknown>)['fengApp'];
  const manifest = parsePluginManifest(raw);
  if (manifest === null) {
    onInvalid(pluginId, manifestIssue(raw));
    return null;
  }
  if (
    typeof raw === 'object' &&
    raw !== null &&
    (raw as Record<string, unknown>)['startup'] === 'eager'
  ) {
    // parsePluginManifest 不认 startup；原样带过去给启动分组用，不改契约。
    return { ...manifest, startup: 'eager' } as PluginManifest;
  }
  return manifest;
}

/**
 * 插件根目录下不是插件的文件夹：扫清单时直接跳过，免得每次启动都把这些目录当坏插件记警告。
 * 只放确实不按插件清单组织的目录；理由写在这里，以后发现新的非插件目录要先确认再往里加。
 */
const NON_PLUGIN_DIRS: ReadonlySet<string> = new Set([
  // 端到端用例的夹具目录，里面是被测插件的临时副本，没有自己的清单。
  '__tests__',
  // 聊天界面源码由 ui-frame 一并构建，目录里只有前端代码，没有 package.json。
  'chat',
  // 宿主进程由基座直接 fork，package.json 只给 Node 认模块类型，没有 fengApp 清单。
  'plugin-host',
]);

export async function scanPluginManifests(
  pluginsDir: string,
  onInvalid: (pluginId: string, reason: string) => void = () => undefined,
): Promise<PluginManifest[]> {
  let entries;
  try {
    entries = await readdir(pluginsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const manifests: PluginManifest[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || NON_PLUGIN_DIRS.has(entry.name)) {
      continue;
    }
    const manifest = await readManifest(join(pluginsDir, entry.name), entry.name, onInvalid);
    if (manifest !== null) {
      manifests.push(manifest);
    }
  }
  return manifests;
}

export function createPluginLoader(options: LoaderOptions): PluginLoader {
  const { ctx, pluginsDir, slots, pluginDataDir } = options;
  // 打包版才认产物目录；空串和没给一样，都按开发版装源码。
  const bundleRoot = options.bundleRoot ?? '';
  const dirOf = options.pluginDirOf ?? ((pluginId: string): string => join(pluginsDir, pluginId));
  const log = options.log ?? ((message: string): void => baseLog.warn('base:loader', message));
  const hostFactory =
    options.hostFactory ??
    ((hostOptions: HostFactoryOptions): PluginHost => createInProcessPluginHost(hostOptions));
  const disabledPluginIds = new Set(
    (options.disabledPluginIds ?? []).filter((id) => !PROTECTED_PLUGIN_IDS.includes(id)),
  );
  function setDisabledPluginIds(pluginIds: readonly string[]): void {
    disabledPluginIds.clear();
    for (const id of pluginIds) {
      if (!PROTECTED_PLUGIN_IDS.includes(id)) {
        disabledPluginIds.add(id);
      }
    }
  }
  const loadedList: LoadedPlugin[] = [];
  const failures = new Map<string, PluginStatusFailure>();
  const statusProviders = new Map<string, () => unknown>();
  const timedOutHosts = new Map<string, { host: PluginHost; reason: string }>();
  let currentTimeouts: Map<string, { host: PluginHost; reason: string }> | null = null;
  // 同一个插件的装卸/重载按编号排队：热重载回调和命令面板会同时进来，谁都不能越过前一步。
  const pluginQueues = new Map<string, Promise<unknown>>();

  function enqueue<T>(pluginId: string, task: () => Promise<T>): Promise<T> {
    const previous = pluginQueues.get(pluginId) ?? Promise.resolve();
    const current = previous.then(task, task);
    // 链尾吞掉失败，只供下一次排队等待；错误本身沿 current 回给调用方。
    const tail = current.then(
      () => undefined,
      () => undefined,
    );
    pluginQueues.set(pluginId, tail);
    void tail.then(() => {
      if (pluginQueues.get(pluginId) === tail) {
        pluginQueues.delete(pluginId);
      }
    });
    return current;
  }

  function clearFailure(pluginId: string): void {
    failures.delete(pluginId);
    timeouts().delete(pluginId);
  }

  function timeouts(): Map<string, { host: PluginHost; reason: string }> {
    return currentTimeouts ?? timedOutHosts;
  }
  /** 没进本轮重试的超时宿主也要在卸载时收干净。 */
  const allTimedOutHosts = new Set<PluginHost>();

  function recordFailure(manifest: PluginManifest, reason: string, retried: boolean): void {
    failures.set(manifest.id, {
      id: manifest.id,
      reason: `插件「${manifest.title}」没装上：${reason}`,
      at: Date.now(),
      retried,
    });
  }

  async function loadOne(
    manifest: PluginManifest,
    retry: { readonly host: PluginHost; readonly reason: string } | null = null,
  ): Promise<LoadedPlugin | null> {
    // 装载路径上建目录、展开只读路径、造能力和造宿主都可能抛；单个插件失败只跳过它。
    try {
      const loaded = await loadOneUnchecked(manifest, retry);
      if (loaded !== null) {
        clearFailure(manifest.id);
      }
      return loaded;
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      log(`插件 ${manifest.id}（${manifest.title}）装载失败：${reason}`);
      recordFailure(manifest, reason, retry !== null);
      return null;
    }
  }

  async function loadOneUnchecked(
    manifest: PluginManifest,
    retry: { readonly host: PluginHost; readonly reason: string } | null,
  ): Promise<LoadedPlugin | null> {
    if (disabledPluginIds.has(manifest.id)) {
      log(`插件「${manifest.title}」在停用清单里，本次跳过。`);
      return null;
    }
    // 已经在跑就别再装一遍：重复装载会叠出第二份定时器和端口，而一次卸载只能摘掉一条。
    const running = loadedList.find((entry) => entry.manifest.id === manifest.id);
    if (running !== undefined) {
      log(`插件「${manifest.title}」已经在跑，本次不重复装载。`);
      return running;
    }

    // 只有界面的插件：没有后端可起，只把清单登记进已装列表，界面入口照 /plugins/<id>/client/ 露给界面。
    if (manifest.server === '') {
      const clientOnly: LoadedPlugin = {
        manifest,
        host: null,
        unloadFailed: false,
        dispose: () => Promise.resolve(),
      };
      loadedList.push(clientOnly);
      ctx.emit(PLUGIN_LOADED_EVENT, { type: PLUGIN_LOADED_EVENT, pluginId: manifest.id });
      return clientOnly;
    }

    // 只有 requires 算硬依赖；optional 服务没提供也照常启动，由插件运行时现取。
    const { gated } = splitRequires(manifest.requires);
    const missing = gated.filter((name: string) => !isServiceProvided(ctx, name));
    if (missing.length > 0) {
      log(`插件「${manifest.title}」缺少服务：${missing.join('、')}，本次不启动。`);
      return null;
    }

    const sourceEntry = join(dirOf(manifest.id), manifest.server);
    // 打包版优先装 build/bundle 里那份单文件；没打包、或这个插件没有产物，就退回源码入口。
    const bundledEntry =
      bundleRoot === '' ? null : join(bundleRoot, 'plugins', manifest.id, 'server', 'index.mjs');
    const entryPath =
      bundledEntry !== null && existsSync(bundledEntry) ? bundledEntry : sourceEntry;
    // ESM 模块缓存按 URL 命中，加文件修改时间做版本号，改过的代码才会拿到新实例。
    let exported: unknown;
    try {
      // 读修改时间也放进 try：清单在、入口文件还没写出来（插件写到一半）时只跳过这一个插件，不拖垮基座。
      const entryUrl = `${pathToFileURL(entryPath).href}?v=${(await stat(entryPath)).mtimeMs}`;
      exported = (await import(entryUrl)) as unknown;
    } catch (error: unknown) {
      log(`插件「${manifest.title}」入口加载失败：${String(error)}`);
      return null;
    }
    // await 期间别的路径可能已经把这个插件装上：这里再查一次，绝不叠第二份。
    const runningAfterImport = loadedList.find((entry) => entry.manifest.id === manifest.id);
    if (runningAfterImport !== undefined) {
      log(`插件「${manifest.title}」已经在跑，本次不重复装载。`);
      return runningAfterImport;
    }
    const record = exported as Record<string, unknown>;
    const apply = record['default'] ?? record['apply'];
    if (typeof apply !== 'function') {
      log(`插件「${manifest.title}」的入口没有导出可执行的 apply。`);
      return null;
    }
    const pluginApply = apply as (ctx: Context, config: unknown) => unknown;

    // 插件的运行数据目录跟着应用走：装载前把这一层建出来，插件经 resources.dataDir 写自己的运行期数据。
    const pluginDir = dirOf(manifest.id);
    const dataDir = join(pluginDataDir, manifest.id);
    mkdirSync(dataDir, { recursive: true });
    // 清单声明的只读路径在这里统一展开；没设的环境变量只记提示，不拦插件装载。
    const { paths: readonlyAllow, notices } = resolveReadonlyPaths(
      manifest.id,
      pluginDir,
      manifest.readonlyPaths ?? [],
    );
    for (const notice of notices) {
      log(notice);
    }
    const capabilities = createPluginCapabilities(manifest.id, {
      pluginDir,
      dataDir,
      readonlyAllow,
    });
    const canTakeOver =
      retry !== null &&
      typeof (retry.host as PluginHost & { takeOverLateStart?: unknown }).takeOverLateStart ===
        'function';
    const buildHost = (): PluginHost =>
      hostFactory({
        pluginId: manifest.id,
        ctx,
        inject: gated,
        provide: manifest.provides,
        slots,
        pluginDir,
        serverEntry: entryPath,
        dataDir,
        readonlyAllow,
        capabilities,
        apply: (pluginCtx: Context, resources: PluginResources) =>
          pluginApply(pluginCtx, resources),
        log,
        ...(retry === null
          ? {}
          : {
              startTimeoutMs: options.retryStartTimeoutMs ?? HOST_RETRY_START_TIMEOUT_MS,
            }),
      });
    let host: PluginHost = canTakeOver && retry !== null ? retry.host : buildHost();
    try {
      if (retry === null) {
        await host.start(manifest);
      } else {
        const takeover = (host as PluginHost & { takeOverLateStart?: () => Promise<unknown> })
          .takeOverLateStart;
        if (typeof takeover === 'function') {
          const handed = await withTimeout(
            Promise.resolve(takeover.call(host)),
            options.retryStartTimeoutMs ?? HOST_RETRY_START_TIMEOUT_MS,
            `插件 ${manifest.id} 重装`,
          );
          // 接管拿到 null：旧宿主已经把资源释放干净、没留下可用的 fiber，
          // 不能把它当成装好的空壳推进列表；丢掉旧宿主，用工厂新建一个重新 start。
          if (handed === null) {
            try {
              await host.dispose();
            } catch (disposeError: unknown) {
              log(`插件「${manifest.title}」空壳宿主释放失败：${String(disposeError)}`);
            }
            host = buildHost();
            await withTimeout(
              Promise.resolve(host.start(manifest)),
              options.retryStartTimeoutMs ?? HOST_RETRY_START_TIMEOUT_MS,
              `插件 ${manifest.id} 重装`,
            );
          }
        } else {
          await withTimeout(
            Promise.resolve(host.start(manifest)),
            options.retryStartTimeoutMs ?? HOST_RETRY_START_TIMEOUT_MS,
            `插件 ${manifest.id} 重装`,
          );
        }
      }
    } catch (error: unknown) {
      log(`插件「${manifest.title}」启动失败：${String(error)}`);
      if (isPluginStartTimeout(error)) {
        // 同进程宿主的晚到 fiber 交给重试接管，这里不能提前 dispose。
        timeouts().set(manifest.id, { host, reason: String(error) });
        allTimedOutHosts.add(host);
        recordFailure(manifest, String(error), false);
        return null;
      }
      try {
        await host.dispose();
      } catch (disposeError: unknown) {
        log(`插件「${manifest.title}」启动失败后释放宿主失败：${String(disposeError)}`);
      }
      recordFailure(manifest, String(error), retry !== null);
      return null;
    }
    // host.start 里也有 await；它返回后再核一次，刚起的重复实例当场释放。
    const runningAfterStart = loadedList.find((entry) => entry.manifest.id === manifest.id);
    if (runningAfterStart !== undefined) {
      try {
        await host.dispose();
      } catch (error: unknown) {
        log(`插件「${manifest.title}」重复实例释放失败：${String(error)}`);
      }
      log(`插件「${manifest.title}」已经在跑，本次不重复装载。`);
      return runningAfterStart;
    }

    const loadedPlugin: LoadedPlugin = {
      manifest,
      host,
      unloadFailed: false,
      dispose: () => host.dispose(),
    };
    loadedList.push(loadedPlugin);
    ctx.emit(PLUGIN_LOADED_EVENT, { type: PLUGIN_LOADED_EVENT, pluginId: manifest.id });
    if (retry !== null) {
      log(`插件「${manifest.title}」重装成功`);
    }
    return loadedPlugin;
  }

  /** 逐个卸载：单个失败只记日志并继续，最后把失败汇总抛出（调研卡硬结论 2）。 */
  async function disposeEntries(entries: readonly LoadedPlugin[], reason: string): Promise<void> {
    const errors: Error[] = [];
    for (const entry of [...entries].reverse()) {
      try {
        await entry.dispose();
        ctx.emit(PLUGIN_UNLOADED_EVENT, {
          type: PLUGIN_UNLOADED_EVENT,
          pluginId: entry.manifest.id,
          reason,
        });
      } catch (error: unknown) {
        const wrapped = error instanceof Error ? error : new Error(String(error));
        errors.push(wrapped);
        entry.unloadFailed = true;
        log(`插件 ${entry.manifest.id} 卸载失败：${wrapped.message}`);
      }
    }
    if (errors.length > 0) {
      throw new AggregateError(errors, `${errors.length} 个插件卸载失败`);
    }
  }

  async function unloadById(pluginId: string, reason: string): Promise<boolean> {
    const index = loadedList.findIndex((entry) => entry.manifest.id === pluginId);
    if (index < 0) {
      return false;
    }
    const entry = loadedList[index];
    if (entry === undefined) {
      return false;
    }
    await disposeEntries([entry], reason);
    const current = loadedList.findIndex((candidate) => candidate === entry);
    if (current >= 0) {
      loadedList.splice(current, 1);
    }
    return true;
  }

  let loadTimings: { id: string; ms: number }[] = [];

  function baseStatusRead(): PluginStatusSnapshot {
    return {
      failures: [...failures.values()],
      plugins: loadedList.map((entry) => entry.manifest.id),
    };
  }
  if (ctx.reflect.props[BASE_PLUGIN_STATUS_SERVICE] === undefined) {
    ctx.provide(BASE_PLUGIN_STATUS_SERVICE, baseStatusRead);
  }

  function registerStatusProvider(name: string, read: () => unknown): Disposable {
    if (name === '' || statusProviders.has(name)) {
      return { dispose: () => undefined };
    }
    statusProviders.set(name, read);
    return {
      dispose: () => {
        if (statusProviders.get(name) === read) {
          statusProviders.delete(name);
        }
      },
    };
  }

  return {
    get loaded(): readonly LoadedPlugin[] {
      return loadedList;
    },
    get loadTimings() {
      return loadTimings;
    },
    get hotReload(): boolean {
      return bundleRoot === '';
    },
    loadAll: async (manifests: readonly PluginManifest[]) => {
      const results: LoadedPlugin[] = [];
      loadTimings = [];
      currentTimeouts = new Map();
      const ordered = orderByDependencies(manifests);
      for (const manifest of ordered) {
        const startedAt = performance.now();
        const loaded = await loadOne(manifest);
        loadTimings.push({ id: manifest.id, ms: Math.round(performance.now() - startedAt) });
        if (loaded !== null) {
          results.push(loaded);
        }
      }
      // 首装超时的插件在整批结束后统一重试一次：非超时错误和停用插件都不在这里。
      for (const manifest of ordered) {
        const retry = timeouts().get(manifest.id);
        if (retry === undefined || disabledPluginIds.has(manifest.id)) {
          continue;
        }
        if (loadedList.some((entry) => entry.manifest.id === manifest.id)) {
          continue;
        }
        const loaded = await loadOne(manifest, retry);
        if (loaded !== null) {
          results.push(loaded);
        }
      }
      for (const [pluginId, timedOut] of currentTimeouts) {
        if (failures.has(pluginId)) {
          await timedOut.host.dispose().catch(() => undefined);
          allTimedOutHosts.delete(timedOut.host);
        }
      }
      currentTimeouts = null;
      return results;
    },
    load: async (manifests: readonly PluginManifest[], pluginId: string) => {
      const manifest = manifests.find((candidate) => candidate.id === pluginId);
      if (manifest === undefined) {
        log(`清单里找不到插件：${pluginId}，本次不启动。`);
        return null;
      }
      return enqueue(pluginId, () => loadOne(manifest));
    },
    reload: async (manifests: readonly PluginManifest[], pluginId: string) => {
      const manifest = manifests.find((candidate) => candidate.id === pluginId);
      if (manifest === undefined) {
        log(`清单里找不到插件：${pluginId}，本次不重载。`);
        return null;
      }
      // 连存两次插件文件时热重载回调会背靠背进来；一律排到同一条队尾依次跑，绝不复用正在跑的那次——
      // 第一次可能已经读完旧文件，复用它会让第二次保存的改动丢掉。
      return enqueue(pluginId, async () => {
        try {
          await unloadById(pluginId, '热重载');
        } catch (error) {
          // 旧实例没卸干净绝不装第二份：不然判重会把没卸掉的旧条目原样返回，热重载静默失效还跑旧代码。
          // 旧条目已由 disposeEntries 标了 unloadFailed 并留在列表里，下次 reload 会先重试卸载。
          log(`插件 ${pluginId} 热重载时卸载旧实例失败，本次不装新实例：${String(error)}`);
          return null;
        }
        return loadOne(manifest);
      });
    },
    unload: async (pluginId: string, reason: string) =>
      enqueue(pluginId, async () => {
        const unloaded = await unloadById(pluginId, reason);
        if (!unloaded) {
          log(`插件 ${pluginId} 本来就没在跑。`);
        }
        return unloaded;
      }),
    unloadAll: async (reason: string) => {
      for (const host of allTimedOutHosts) {
        await host.dispose().catch(() => undefined);
      }
      allTimedOutHosts.clear();
      const current = [...loadedList];
      for (const entry of current) {
        entry.unloadFailed = false;
      }
      try {
        await disposeEntries(current, reason);
      } finally {
        for (const entry of current) {
          if (entry.unloadFailed === true) {
            continue;
          }
          const index = loadedList.findIndex((candidate) => candidate === entry);
          if (index >= 0) {
            loadedList.splice(index, 1);
          }
        }
      }
    },
    setDisabledPluginIds,
    get startupFailures(): readonly PluginStatusFailure[] {
      return [...failures.values()];
    },
    get status() {
      return baseStatusRead();
    },
    statusService: baseStatusRead,
    registerStatusProvider,
    resourceCounts: async (pluginId: string) => {
      const entry = loadedList.find((candidate) => candidate.manifest.id === pluginId);
      // 只有界面的插件没有后端，也就没有代管的资源可数。
      if (entry === undefined || entry.host === null) {
        return null;
      }
      const state = (await entry.host.invoke('resources')) as { counts: ResourceCounts };
      return state.counts;
    },
  };
}
