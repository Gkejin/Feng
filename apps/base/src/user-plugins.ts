import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { watch, type FSWatcher } from 'chokidar';
import {
  panelDeclarationsOf,
  parsePluginManifest,
  type IframePanelDeclaration,
  type PluginManifest,
  type UserPluginState,
  type UserPluginView,
} from '@feng/contracts';

/**
 * 数据文件夹里的插件（风改自己）：用户或风放进「数据\设置\插件\<编号>\」的，写法和内置插件一样。
 * 第一次见到的先不装，用户在设置里点了「装上」才装；装上以后改了代码照样热重载。
 * 编号和内置插件撞了、清单写错、文件夹名和编号对不上的，列出来说清原因，不装。
 */
export interface UserPluginEntry {
  /** 文件夹名。 */
  readonly folder: string;
  readonly dir: string;
  readonly title: string;
  /** 能装时的清单；装不了是 null，原因在 problem。 */
  readonly manifest: PluginManifest | null;
  readonly problem: string | null;
}

export async function scanUserPlugins(
  root: string,
  builtinIds: ReadonlySet<string>,
): Promise<UserPluginEntry[]> {
  let folders: string[];
  try {
    folders = (await readdir(root, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b, 'zh-CN'));
  } catch {
    return [];
  }
  const entries: UserPluginEntry[] = [];
  for (const folder of folders) {
    const dir = join(root, folder);
    let manifest: PluginManifest | null = null;
    let problem: string | null = null;
    try {
      const parsed = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as unknown;
      const raw =
        typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)['fengApp']
          : undefined;
      manifest = parsePluginManifest(raw);
      if (manifest === null) problem = 'package.json 里的 fengApp 清单写得不对';
    } catch {
      problem = '没有 package.json，或者读不了';
    }
    if (manifest !== null && manifest.id !== folder) {
      problem = `文件夹名要和清单里的编号一样：清单写的是「${manifest.id}」`;
    } else if (manifest !== null && builtinIds.has(manifest.id)) {
      problem = `编号「${manifest.id}」和内置插件撞了，换一个`;
    }
    entries.push({
      folder,
      dir,
      title: manifest?.title ?? folder,
      manifest: problem === null ? manifest : null,
      problem,
    });
  }
  return entries;
}

export interface UserPluginFacts {
  readonly approved: readonly string[];
  readonly disabled: readonly string[];
  readonly loaded: ReadonlySet<string>;
  /** 点了装上却没起来的原因，按编号。 */
  readonly failures: ReadonlyMap<string, string>;
}

function stateOf(entry: UserPluginEntry, facts: UserPluginFacts): UserPluginState {
  const id = entry.manifest?.id ?? entry.folder;
  if (entry.problem !== null) return 'invalid';
  if (!facts.approved.includes(id)) return 'pending';
  if (facts.disabled.includes(id)) return 'disabled';
  return facts.loaded.has(id) ? 'loaded' : 'failed';
}

export function userPluginViews(
  entries: readonly UserPluginEntry[],
  facts: UserPluginFacts,
): UserPluginView[] {
  return entries.map((entry) => {
    const id = entry.manifest?.id ?? entry.folder;
    const state = stateOf(entry, facts);
    const reason =
      state === 'invalid'
        ? (entry.problem ?? undefined)
        : state === 'failed'
          ? (facts.failures.get(id) ?? '没起来，看基座日志')
          : undefined;
    return {
      id,
      title: entry.title,
      dir: entry.dir,
      state,
      ...(reason === undefined ? {} : { reason }),
    };
  });
}

/** 该装着的：清单能用、点过装上、不在停用清单里。 */
export function wantedUserPluginIds(
  entries: readonly UserPluginEntry[],
  approved: readonly string[],
  disabled: readonly string[],
): string[] {
  return entries
    .filter((entry) => entry.manifest !== null)
    .map((entry) => entry.folder)
    .filter((id) => approved.includes(id) && !disabled.includes(id));
}

export type UserPluginChange =
  | { readonly kind: 'rescan' }
  | { readonly kind: 'server' | 'client'; readonly pluginId: string; readonly file: string };

/**
 * 盯数据文件夹里的插件：加了、删了文件夹或改了 package.json 要重扫；改了 server、client 下的文件
 * 和内置插件一样只重载那一个，或只换界面。插件写自己的日志不触发。
 */
export function classifyUserPluginPath(relativePath: string): UserPluginChange | null {
  const segments = relativePath.split(/[\\/]/u).filter((segment) => segment !== '');
  const [pluginId, first, second] = segments;
  if (pluginId === undefined || pluginId.startsWith('.')) return null;
  if (segments.length === 1) return { kind: 'rescan' };
  if (segments.length === 2 && first === 'package.json') return { kind: 'rescan' };
  if (relativePath.endsWith('.log')) return null;
  const folder = first === 'dist' ? second : first;
  if (folder !== 'server' && folder !== 'client') return null;
  return { kind: folder, pluginId, file: segments.slice(1).join('/') };
}

export function watchUserPlugins(
  root: string,
  onChange: (change: UserPluginChange) => void,
): { readonly ready: Promise<void>; close(): Promise<void> } {
  const watcher: FSWatcher = watch(root, {
    ignoreInitial: true,
    awaitWriteFinish: { stabilityThreshold: 80, pollInterval: 20 },
    ignored: (path: string) => path.includes('node_modules') || path.endsWith('.log'),
  });
  const report = (path: string): void => {
    const relativePath = path.slice(root.length).replace(/^[\\/]+/u, '');
    if (relativePath === '') return;
    const change = classifyUserPluginPath(relativePath);
    if (change !== null) onChange(change);
  };
  watcher
    .on('add', report)
    .on('change', report)
    .on('unlink', report)
    .on('addDir', report)
    .on('unlinkDir', report);
  const ready = new Promise<void>((resolve) => {
    watcher.once('ready', () => resolve());
  });
  return {
    ready,
    close: async () => {
      await watcher.close();
    },
  };
}

export interface UserPluginLoader {
  readonly loaded: readonly { readonly manifest: PluginManifest }[];
  load(manifests: readonly PluginManifest[], pluginId: string): Promise<unknown>;
  unload(pluginId: string, reason: string): Promise<unknown>;
  reload(manifests: readonly PluginManifest[], pluginId: string): Promise<unknown>;
}

export interface UserPluginManagerDeps {
  readonly root: string;
  readonly builtinIds: ReadonlySet<string>;
  readonly loader: UserPluginLoader;
  /** 现在的设置：点过装上的、停用的。 */
  readonly settings: () => {
    readonly approved: readonly string[];
    readonly disabled: readonly string[];
  };
  /** 降档启动（只装验过的、最小集合）时数据文件夹里的插件一个都不装。 */
  readonly enabled: boolean;
  /** 装上、卸下、换了清单以后：基座重新广播插件状态。 */
  readonly onStateChanged: () => void;
  /** 只改了界面文件：和内置插件一样只换界面那一侧。 */
  readonly onClientChanged: (pluginId: string, file: string) => void;
  readonly log: (message: string) => void;
  /** 重扫前等多久，把一连串文件变动并成一次；测试里调短。 */
  readonly settleMs?: number;
}

export interface UserPluginManager {
  /** 第一次扫、装上该装的、开始盯文件夹。 */
  start(): Promise<void>;
  /** 设置变了（点了装上、停用）以后，按现在的设置装卸。 */
  reconcile(): Promise<void>;
  dirOf(pluginId: string): string | undefined;
  /** 这个编号是不是数据文件夹里的插件（含装不了的）。 */
  isUserPlugin(pluginId: string): boolean;
  /** 装着的那些在清单里写的面板，换成插槽声明。 */
  panelDeclarations(): IframePanelDeclaration[];
  views(): UserPluginView[];
  close(): Promise<void>;
}

export function createUserPluginManager(deps: UserPluginManagerDeps): UserPluginManager {
  let entries: UserPluginEntry[] = [];
  const loadedIds = new Set<string>();
  const failures = new Map<string, string>();
  let chain: Promise<void> = Promise.resolve();
  let watcher: { readonly ready: Promise<void>; close(): Promise<void> } | null = null;
  let rescanTimer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;

  const manifests = (): PluginManifest[] =>
    entries.flatMap((entry) => (entry.manifest === null ? [] : [entry.manifest]));

  /** 装卸一件一件来：几个文件变动挤在一起时不会同时装同一个插件。 */
  function queue(work: () => Promise<void>): Promise<void> {
    chain = chain.then(work).catch((error: unknown) => {
      deps.log(
        `数据文件夹里的插件处理出错：${error instanceof Error ? error.message : String(error)}`,
      );
    });
    return chain;
  }

  async function reconcileNow(): Promise<void> {
    if (!deps.enabled || closed) return;
    const { approved, disabled } = deps.settings();
    const wanted = new Set(wantedUserPluginIds(entries, approved, disabled));
    for (const id of [...loadedIds]) {
      if (wanted.has(id)) continue;
      await deps.loader.unload(id, '数据文件夹里的插件停用或删了');
      loadedIds.delete(id);
    }
    for (const id of wanted) {
      if (loadedIds.has(id)) continue;
      const loaded = await deps.loader.load(manifests(), id);
      if (loaded === null || loaded === undefined) {
        failures.set(id, '没起来：入口加载失败、缺服务或启动出错，看基座日志');
      } else {
        failures.delete(id);
        loadedIds.add(id);
      }
    }
    deps.onStateChanged();
  }

  async function rescanNow(): Promise<void> {
    const before = new Map(manifests().map((manifest) => [manifest.id, JSON.stringify(manifest)]));
    entries = await scanUserPlugins(deps.root, deps.builtinIds);
    // 清单改了的、正装着的，重装一遍才用上新清单（入口、要的服务、权限）。
    for (const manifest of manifests()) {
      const old = before.get(manifest.id);
      if (old !== undefined && old !== JSON.stringify(manifest) && loadedIds.has(manifest.id)) {
        await deps.loader.reload(manifests(), manifest.id);
      }
    }
    await reconcileNow();
  }

  function onChange(change: UserPluginChange): void {
    if (change.kind === 'rescan') {
      if (rescanTimer !== null) clearTimeout(rescanTimer);
      rescanTimer = setTimeout(() => {
        rescanTimer = null;
        void queue(rescanNow);
      }, deps.settleMs ?? 200);
      return;
    }
    if (!loadedIds.has(change.pluginId)) return;
    if (change.kind === 'client') {
      deps.onClientChanged(change.pluginId, change.file);
      return;
    }
    void queue(async () => {
      await deps.loader.reload(manifests(), change.pluginId);
      deps.onStateChanged();
    });
  }

  return {
    async start() {
      await queue(rescanNow);
      watcher = watchUserPlugins(deps.root, onChange);
      await watcher.ready;
    },
    reconcile: () => queue(reconcileNow),
    dirOf(pluginId) {
      return entries.find((entry) => entry.manifest !== null && entry.folder === pluginId)?.dir;
    },
    panelDeclarations() {
      return manifests()
        .filter((manifest) => loadedIds.has(manifest.id))
        .flatMap((manifest) => panelDeclarationsOf(manifest));
    },
    isUserPlugin(pluginId) {
      return loadedIds.has(pluginId) || entries.some((entry) => entry.folder === pluginId);
    },
    views() {
      const { approved, disabled } = deps.settings();
      return userPluginViews(entries, {
        approved,
        disabled,
        loaded: new Set(loadedIds),
        failures,
      });
    },
    async close() {
      closed = true;
      if (rescanTimer !== null) clearTimeout(rescanTimer);
      await watcher?.close();
      await chain;
    },
  };
}
