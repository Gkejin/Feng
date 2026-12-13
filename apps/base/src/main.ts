import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  AppError,
  AUDIT_ENTRY_EVENT,
  MEMBER_UPDATE_EVENT,
  MEMORY_RULES_READER_SERVICE,
  SCHEDULES_STORE_SERVICE,
  parseAuditEntryEvent,
  parsePluginEvent,
  parsePluginLogEvent,
  withPluginSource,
  BASE_PLUGIN_EVENT_OWNERS,
  PLUGIN_HMR_EVENT,
  PLUGIN_LOG_EVENT,
  AVATAR_UPDATED_EVENT,
  BUTLER_SECRET_SERVICE,
  FENG_MODEL_LAUNCH_SERVICE,
  parseFengModelLaunchRole,
  DISABLED_PLUGINS_SETTING_KEY,
  BACKUP_SCHEDULE_SETTING_KEY,
  USER_PLUGINS_APPROVED_SETTING_KEY,
  USER_PLUGINS_DIR_NAME,
  normalizeDisabledPluginIds,
  type SettingsDeclarationsView,
  type SettingsView,
  type AnyPluginCommand,
  type IframePanelDeclaration,
  type PluginManifest,
  HOST_REPLY_EVENT,
  HOST_REQUEST_EVENT,
  hostPermissionOf,
  parseHostAskRequest,
} from '@feng/contracts';
import { createAuditWriter } from './audit';
import { createAvatarStore } from './avatar-store';
import { createButlerSecretVault } from './butler-secret-vault';
import { applyFirstRunDefaults } from './default-disabled';
import { createFengModelLaunchStore } from './feng-model-launch';
import { readRulesTextDetailed, type RulesTextResult } from './memory-rules';
import {
  APPROVALS_STORE_SERVICE,
  createApprovalsStore,
  createGroupsStore,
  createMemoryStore,
  createSchedulesStore,
  createDispatchRulesStore,
  createTaskCenterStore,
  DISPATCH_RULES_STORE_SERVICE,
  GROUPS_STORE_SERVICE,
  createSettingsService,
  createWorktreeStore,
  MEMORY_STORE_SERVICE,
  openStore,
  TASK_CENTER_STORE_SERVICE,
  WORKTREES_STORE_SERVICE,
} from '@feng/store';
import { createKernel, type Kernel } from './kernel';
import {
  createRuntimeErrorGuard,
  currentPluginId,
  installProcessErrorHandlers,
  runWithPlugin,
} from './kernel/error-attribution';
import { resolveBundleRoot, startHotReloader } from './kernel/bundle-start';
import { executePluginCommand } from './command-handler';
import { STARTUP_STAGE_FILE_NAME, type StartupStage } from '@feng/contracts';
import {
  createPluginLoader,
  scanPluginManifests,
  scheduleDeferredPlugins,
  splitStartupPlugins,
  type PluginLoader,
} from './kernel/loader';
import { createUtilityProcessHost } from './kernel/host/utility-process-host';
import { createKernelServices } from './kernel/services';
import {
  baseDataFolder,
  isStandaloneLaunch,
  resolveDataDirs,
  resolveProgramRoot,
  runtimeAddressPath,
} from './data-dir';
import { acquireSingleInstance, requireInstanceLock } from './single-instance';
import { withExternalPaths } from './settings-external-paths';
import { reportStoreFault } from './store-fault';
import { createRateLimiter } from './rate-limit';
import { createStopRequest } from './stop-request';
import {
  buildRuntimeAddress,
  removeRuntimeAddress,
  sendHandshake,
  writeRuntimeAddress,
} from './handshake';
import {
  TEST_CRASH_EXIT_CODE,
  lastGoodConfigPath,
  readStartMode,
  scheduleLastGoodWrite,
  selectStartPlugins,
  shouldCrashForTest,
  summarizeStartModeReason,
} from './start-mode';
import { startBaseServer } from './http';
import { startTaskMcpPipe, type BaseTaskMcpPipe } from './task-mcp-pipe';
import { pluginClientEntries } from './plugins-routes';
import { watchParentPortForShutdown, type ParentPortLike } from './parent-port-shutdown';
import { log } from './log';
import { normalizeBackupSchedule, startBackupSchedule } from './backup-schedule';
import { createSettingsChangeNotifier } from './settings-change';
import { createDisabledPluginSync } from './plugin-disabled-sync';
import { createUserPluginManager, type UserPluginManager } from './user-plugins';
import { createShutdownHandler } from './shutdown';
import { createToken } from './token';
import {
  attachWebSocket,
  broadcastPluginEvent,
  broadcastPluginState,
  broadcastSettingsChange,
  closeWebSocketServer,
} from './ws';
import { clearStartupStage, writeStartupStage } from './startup-stage';
import {
  STARTUP_FAILURE_FILE_NAME,
  clearStartupFailure,
  writeStartupFailure,
} from './startup-failure';

let startupStageFile = '';
/** 握手之后出错的失败记录：阶段文件那时已删，就写在同目录的这份文件里，壳停下时读它。 */
let startupFailureFile = '';
let startupStage: StartupStage = '读设置';
let startupSettled = false;

function markStartupStage(stage: StartupStage): void {
  startupStage = stage;
  if (startupStageFile !== '') {
    writeStartupStage(startupStageFile, stage);
  }
}

async function main(): Promise<void> {
  // 启动各段用时：握手时写一行日志，排查启动耗时问题时先看这一行。
  const bootStartedAt = performance.now();
  const laps: string[] = [];
  let lapAt = bootStartedAt;
  const lap = (name: string): void => {
    const now = performance.now();
    laps.push(`${name} ${String(Math.round(now - lapAt))}ms`);
    lapAt = now;
  };
  const token = createToken();
  const staticRoot = join(__dirname, '../../ui/dist');
  const pluginsDir = join(__dirname, '../../../plugins');
  // 打包版插件产物的根目录：发布脚本和窗口壳在打包版里经环境变量传下来；没传就照旧装源码、开热重载。
  const bundleRoot = resolveBundleRoot(process.env);
  // 设置与插件数据目录都由窗口壳算好后随启动参数传下来，基座不自己算用户目录。
  const dirs = resolveDataDirs(process.argv);
  // 这两条路径在拿锁之前就定下：拿锁、开库这些最早期出错时也留得下失败记录。
  startupStageFile = join(dirs.root, STARTUP_STAGE_FILE_NAME);
  startupFailureFile = join(dirs.root, STARTUP_FAILURE_FILE_NAME);
  // 同一个数据文件夹只许起一个基座：两个进程同时开库会互相抢、把库写坏。
  // 先拿锁，拿不到就把已有实例的地址打出来、以 0 退出，这一趟不开库；
  // 拿锁失败（数据目录不可写、盘满、接管死锁没成）直接抛错走下面的失败记录，别被当成拿到锁开库。
  const instance = requireInstanceLock(acquireSingleInstance(dirs.root));
  if (instance.kind === 'busy') {
    const existing = instance.address;
    log.warn(
      'base:single-instance',
      existing === null
        ? `数据文件夹 ${dirs.root} 已有基座在跑（地址文件还没写出来），这一趟不再开库，直接退出。`
        : `数据文件夹 ${dirs.root} 已有基座在跑：端口 ${String(existing.port)}，地址写在 ${runtimeAddressPath(dirs.root)}，这一趟不再开库，直接退出。`,
    );
    process.exit(0);
  }
  // 不管怎么退（关停、崩了、测试造崩）都放锁，免得下一个进程被这趟的死锁挡住。
  process.once('exit', instance.release);
  markStartupStage('读设置');
  const programRoot = resolveProgramRoot(process.argv, dirs.root);
  // 数据盘读写出错（移动硬盘拔了、盘满、只读）就停写并告诉壳，接着写只会把库写坏。
  // 备份目录和设置库放在同一个数据文件夹：坏库自动恢复就从这里倒着找最近一份能用的备份。
  const backupDir = join(dirs.settings, '备份');
  const store = openStore(join(dirs.settings, 'settings.db'), undefined, {
    backupDir,
    onDiskFault: (fault) => {
      reportStoreFault(fault, (message) => {
        log.error('base:store', message);
      });
    },
    // 坏库被备份顶回来时记一行：界面另有横幅告诉用户，日志里留一份给查问题的。
    onRestored: (result) => {
      log.warn('base:backup', `设置库没通过体检，已从备份恢复：${result.restoredFrom}`);
    },
  });
  // 这次开库是否从备份恢复过：随握手报给壳，界面据此出「已从备份恢复」横幅。
  const storeRecovery = store.restoreResult ?? null;
  const { findSecrets, redact } = await import('../../../packages/redact/index.mjs');
  const audit = createAuditWriter(store);
  const settingsChangeHolder: {
    current: ((view: SettingsView, requestId?: string | null) => void) | undefined;
  } = { current: undefined };
  let syncChain: Promise<void> = Promise.resolve();
  // 外部路径存成两段、按这台电脑解析：换了盘符，设置里的路径照样能用。
  const pathAwareSettings = withExternalPaths(createSettingsService(store), {
    programRoot,
    exists: existsSync,
  });
  const settings = createSettingsChangeNotifier(pathAwareSettings, (view, requestId) => {
    settingsChangeHolder.current?.(view, requestId);
  });
  // 设置库按档备份、留 3 份：启动先查一次（maybeBackup 看最新那份到没到档位间隔，到了才真备），
  // 之后按档位定期再查；设置里改了档位就重设节奏。盘满、只读这类失败只记一行日志，不挡启动、不弹窗。
  const backupTrigger = startBackupSchedule<NodeJS.Timeout>(store.db, backupDir, {
    now: () => Date.now(),
    setInterval: (handler, ms) => setInterval(handler, ms),
    clearInterval: (handle) => clearInterval(handle),
    log: (message) => log.error('base:backup', message),
    getSchedule: () => normalizeBackupSchedule(settings.get(BACKUP_SCHEDULE_SETTING_KEY)),
  });
  const butlerSecretVault = createButlerSecretVault();
  const fengModelLaunch = createFengModelLaunchStore();
  const startupReport = settings.startupReport();
  if (startupReport !== null) {
    log.error('base:settings', startupReport.message);
  }
  let loadedManifests: readonly PluginManifest[] = [];
  // 这次启动档位下的全部内置插件（含关掉的），只给 /plugin-catalog 用；启动算好后就不再变。
  let catalogManifests: readonly PluginManifest[] = [];
  interface SlotServiceView {
    readonly declarations?: readonly IframePanelDeclaration[];
  }
  const slotHolder: { current: SlotServiceView | undefined } = { current: undefined };
  const settingsDeclarationsHolder: {
    current: SettingsDeclarationsView | undefined;
  } = { current: undefined };

  const avatarStore = createAvatarStore(store, dirs.pluginData);
  // 数据文件夹里的插件（风改自己）：「数据\设置\插件\<编号>\」，装完内置插件、握手以后再管它们。
  const userPluginsDir = join(dirs.settings, USER_PLUGINS_DIR_NAME);
  mkdirSync(userPluginsDir, { recursive: true });
  const userPluginsHolder: { current: UserPluginManager | null } = { current: null };
  // HTTP /shutdown 和信号共用同一个请求入口：关停流程没装好时先记一次，装好再补跑。
  const stopRequest = createStopRequest();
  markStartupStage('启动基座');
  const started = await startBaseServer(
    token,
    staticRoot,
    {
      dir: pluginsDir,
      list: () => loadedManifests,
      catalog: () => catalogManifests,
      userPluginDirOf: (pluginId: string) => userPluginsHolder.current?.dirOf(pluginId),
      userPlugins: () => userPluginsHolder.current?.views() ?? [],
    },
    {
      settings,
      snapshotDir: join(dirs.settings, 'snapshots'),
      rateLimiter: createRateLimiter(),
      onChange: (view, requestId) => {
        broadcastSettingsChange(webSocketServer, view, requestId);
        // setMany 已把这轮装卸排进 syncChain，交出去让 PATCH 路由等它做完再回。
        return syncChain;
      },
    },
    {
      // 数据文件夹里装着的插件在清单里写了面板，接在内置面板后面。
      list: () => [
        ...(slotHolder.current?.declarations ?? []),
        ...(userPluginsHolder.current?.panelDeclarations() ?? []),
      ],
    },
    {
      settingsDeclarations: {
        list: () => settingsDeclarationsHolder.current ?? { groups: [], index: [] },
      },
      audit,
      avatar: avatarStore,
      butlerSecretVault,
      fengModelLaunch,
      onShutdown: () => {
        stopRequest.request();
      },
    },
  );
  const kernel: Kernel = await createKernel();
  const kernelServices = createKernelServices();
  kernel.ctx.provide(WORKTREES_STORE_SERVICE, createWorktreeStore(store));
  kernel.ctx.provide(SCHEDULES_STORE_SERVICE, createSchedulesStore(store));
  kernel.ctx.provide(DISPATCH_RULES_STORE_SERVICE, createDispatchRulesStore(store));
  kernel.ctx.provide(TASK_CENTER_STORE_SERVICE, createTaskCenterStore(store));
  kernel.ctx.provide(GROUPS_STORE_SERVICE, createGroupsStore(store));
  kernel.ctx.provide(APPROVALS_STORE_SERVICE, createApprovalsStore(store));
  kernel.ctx.provide(MEMORY_STORE_SERVICE, createMemoryStore(store, { redact, findSecrets }));
  kernel.ctx.provide('settings:service', settings);
  kernel.ctx.provide(FENG_MODEL_LAUNCH_SERVICE, {
    get: (role?: unknown) => fengModelLaunch.get(parseFengModelLaunchRole(role) ?? 'feng'),
  });
  kernel.ctx.provide(BUTLER_SECRET_SERVICE, {
    // ctx.provide 给所有插件挂的是同一个对象，拿不到「谁在取」；
    // 用内核的插件归因补上调用方插件 id，非管家一律取不到明文。
    take: (nonce: string) => butlerSecretVault.take(nonce, currentPluginId() ?? ''),
  });
  // 规则路径可以是文件，也可以是「我的」这样的记忆文件夹（读最外层的通用记忆.md）。
  kernel.ctx.provide(MEMORY_RULES_READER_SERVICE, (path: string): RulesTextResult =>
    readRulesTextDetailed(path),
  );
  // 默认仍是 M2 的同进程兜底；M4-隔3 的跨进程路径由环境变量显式开启，
  // spike 数字达标且独立 verify:isolation 验过三类探针后才切，不带病切换。
  const useProcessHost = process.env['FENG_PLUGIN_HOST'] === 'process';
  const eventBridgeHolder: {
    current: { emit(event: string, payload: Record<string, unknown>): void } | null;
  } = { current: null };
  // 新装第一次建设置库时写一次默认停用表（成员插件开着，工作台、外部服务、清理帮手对话和开发用的关着）；
  // 老用户第一次打开新版时补一次左栏顺序。写完就完全照用户的，之后每次启动都不再碰。
  const firstRunDefaults = applyFirstRunDefaults(settings);
  if (firstRunDefaults.disabledWritten || firstRunDefaults.orderWritten) {
    const written = [
      firstRunDefaults.disabledWritten ? '默认停用表' : '',
      firstRunDefaults.orderWritten ? '左栏顺序' : '',
    ].filter((item) => item !== '');
    log.info('base:settings', `首次打开的默认值写好了：${written.join('、')}`);
  }
  // 停用清单启动时读一次装出初始状态；运行中由设置变更同步器继续装卸。
  const disabledPluginIds = normalizeDisabledPluginIds(settings.get(DISABLED_PLUGINS_SETTING_KEY));
  // 成员（风、Claude）的子进程按插件根找自己的 ACP 端脚本：打包版里插件的 launch.mjs 被打进
  // build/bundle/plugins/<插件id>/server/index.mjs，按自身位置拼出的 agent/acp-agent.mjs 不存在、
  // 子进程会秒退，所以把插件根写进环境变量，成员启动时先按 <插件根>/<插件id>/agent/ 找。
  process.env['FENG_PLUGINS_ROOT'] = pluginsDir;
  const loader: PluginLoader = createPluginLoader({
    ctx: kernel.ctx,
    pluginsDir,
    bundleRoot,
    pluginDirOf: (pluginId: string) =>
      userPluginsHolder.current?.dirOf(pluginId) ?? join(pluginsDir, pluginId),
    slots: kernelServices.slots,
    pluginDataDir: dirs.pluginData,
    disabledPluginIds,
    log: (message: string) => log.warn('base:loader', message),
    ...(useProcessHost
      ? {
          hostFactory: (options) =>
            createUtilityProcessHost({
              pluginId: options.pluginId,
              pluginDir: options.pluginDir,
              serverEntry: options.serverEntry,
              dataDir: options.dataDir,
              inject: options.inject,
              onEvent: (event, payload) => {
                eventBridgeHolder.current?.emit(event, withPluginSource(payload, options.pluginId));
              },
              log: (message: string) => log.warn('base:process-host', message),
            }),
        }
      : {}),
  });
  // 档位由窗口壳经环境变量传下来：normal 全装，last-good 只装验过的那组，safe 只留最小集合。
  lap('开库和起服务');
  markStartupStage('装插件');
  const startMode = readStartMode();
  const builtinManifests = await scanPluginManifests(pluginsDir, (directory, reason) => {
    log.warn('base:loader', `插件清单不合格，没装：${directory}，原因：${reason}`);
  });
  const selection = await selectStartPlugins({
    mode: startMode,
    pluginsDir,
    manifests: builtinManifests,
    configPath: lastGoodConfigPath(dirs.root),
  });
  for (const reason of selection.skipReasons) {
    log.warn('base:start-mode', reason);
  }
  // 示例面板是装卸/热重载的测试夹具，正式启动不装；e2e 由环境变量显式打开。
  const testFixtures = process.env['FENG_TEST_PLUGINS'] === '1';
  const manifests = testFixtures
    ? selection.manifests
    : selection.manifests.filter((manifest) => manifest.id !== 'sample-panel');
  catalogManifests = manifests;
  const startupGroups = splitStartupPlugins(manifests);
  await loader.loadAll(startupGroups.eager);
  lap('装必需插件');
  loadedManifests = loader.loaded.map((entry) => entry.manifest);
  slotHolder.current = (kernel.ctx as unknown as Record<string, SlotServiceView | undefined>)[
    'ui-frame:slots'
  ];
  const settingsService = (
    kernel.ctx as unknown as Record<string, SettingsDeclarationsView | undefined>
  )['settings:declarations'];
  if (settingsService !== undefined) {
    settingsDeclarationsHolder.current = settingsService;
  }

  // 装卸和设置同步共用一条链：并发命令排队执行，loader 的重复装载保护才拦得住第二份。
  const enqueue = <T>(task: () => Promise<T>): Promise<T> => {
    const result = syncChain.then(task);
    // 链尾吞掉失败保持队列活着；失败仍沿 result 回给调用方处理。
    syncChain = result.then(
      () => undefined,
      (error: unknown) => log.error('base:plugin-toggle', error),
    );
    return result;
  };
  const loadedPluginIds = (): ReadonlySet<string> =>
    new Set(loader.loaded.map((entry) => entry.manifest.id));
  const webSocketServer = attachWebSocket(started.server, token, {
    snapshot: () => pluginClientEntries(loadedManifests),
    onCommand: (command: AnyPluginCommand) => {
      void executePluginCommand(command, {
        manifests: () => manifests,
        loadedPluginIds,
        // 把命令目标插件打进内核归因，管家处理 ask 时才能报出自己的插件 id，
        // 金库据此只认管家领明文；别的插件没有这个上下文就取不到。
        emit: (event, payload) =>
          runWithPlugin(command.pluginId, () => eventBridge.emit(event, payload)),
        load: (all, pluginId) => enqueue(() => loader.load(all, pluginId)),
        unload: (pluginId, reason) =>
          enqueue(async () => {
            await loader.unload(pluginId, reason);
          }),
        entries: () => {
          loadedManifests = loader.loaded.map((entry) => entry.manifest);
          return pluginClientEntries(loadedManifests);
        },
        reply: (plugins, requestId, error) =>
          broadcastPluginState(webSocketServer, plugins, requestId, error),
      });
    },
  });

  const syncDisabledPlugins = createDisabledPluginSync({
    manifests: () => manifests,
    loader,
    initialDisabledPluginIds: disabledPluginIds,
    owns: (pluginId: string) => userPluginsHolder.current?.isUserPlugin(pluginId) !== true,
    onStateChanged: () => {
      loadedManifests = loader.loaded.map((entry) => entry.manifest);
      broadcastPluginState(webSocketServer, pluginClientEntries(loadedManifests));
    },
    onFailure: ({ pluginId, action, reason, requestId }) => {
      loadedManifests = loader.loaded.map((entry) => entry.manifest);
      log.error(
        'base:plugin-toggle',
        `插件「${pluginId}」${action === 'load' ? '装载' : '卸载'}失败：${reason}`,
      );
      broadcastPluginState(webSocketServer, pluginClientEntries(loadedManifests), requestId, {
        code: action === 'load' ? 'PLUGIN_LOAD_FAILED' : 'PLUGIN_UNLOAD_FAILED',
        message: reason,
      });
    },
  });
  settingsChangeHolder.current = (view, requestId) => {
    // 档位可能刚改过：按新档位重设查勤节奏，备份间隔由 maybeBackup 每次现读。
    backupTrigger.reschedule();
    syncChain = syncChain
      .then(() => syncDisabledPlugins(view, requestId))
      .then(() => userPluginsHolder.current?.reconcile())
      .catch((error: unknown) => log.error('base:plugin-toggle', error));
  };

  // 示例插件产出的假事件由基座原样广播给壳；事件形状先过契约守卫。
  const eventBridge = kernel.ctx as unknown as {
    on(event: string, listener: (payload: unknown) => void): () => void;
    emit(event: string, payload: Record<string, unknown>): void;
  };
  eventBridgeHolder.current = eventBridge;
  for (const [eventName, allowedOwners] of Object.entries(BASE_PLUGIN_EVENT_OWNERS)) {
    eventBridge.on(eventName, (payload: unknown) => {
      const event = parsePluginEvent(payload);
      if (event !== null && event.type === eventName && allowedOwners.includes(event.pluginId)) {
        if (event.type === AVATAR_UPDATED_EVENT && event.avatar !== undefined) {
          avatarStore.upsert(event.avatar);
        }
        broadcastPluginEvent(webSocketServer, event);
      }
    });
  }

  // 插件请本体代办：清单 permissions 写了 host:<能力> 才转给本体，没写的基座当场回拒绝，本体那边不再核。
  eventBridge.on(HOST_REQUEST_EVENT, (payload: unknown) => {
    const request = parseHostAskRequest(payload);
    if (request === null) return;
    const manifest = loadedManifests.find((entry) => entry.id === request.pluginId);
    const needed = hostPermissionOf(request.op);
    if (manifest?.permissions.includes(needed) !== true) {
      eventBridge.emit(HOST_REPLY_EVENT, {
        requestId: request.requestId,
        ok: false,
        error: `插件「${request.pluginId}」的清单里没写 ${needed}，风的本体不替它办`,
      });
      return;
    }
    broadcastPluginEvent(webSocketServer, request);
  });

  // 插件不许直接用 console：要留痕就发 plugin/log，基座按级别写进自己的日志（照常抹掉密钥）。
  eventBridge.on(PLUGIN_LOG_EVENT, (payload: unknown) => {
    const entry = parsePluginLogEvent(payload);
    if (entry !== null) {
      log[entry.level](`plugin:${entry.pluginId}`, entry.message);
    }
  });
  // 审计唯一写入口：插件只发 audit/entry，基座在这里统一 append。
  eventBridge.on(AUDIT_ENTRY_EVENT, (payload: unknown) => {
    const entry = parseAuditEntryEvent(payload);
    if (entry !== null) {
      audit.append(entry);
    }
  });
  // 成员自主执行的命令即使闸门关掉也要留痕，任务 id 从事件体里取，取不到归到 unknown。
  eventBridge.on(MEMBER_UPDATE_EVENT, (payload: unknown) => {
    const event = parsePluginEvent(payload);
    if (event?.type !== MEMBER_UPDATE_EVENT) {
      return;
    }
    if (event.kind !== 'tool_call') {
      return;
    }
    let detail: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(event.text);
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        detail = parsed as Record<string, unknown>;
      }
    } catch {
      return;
    }
    const command = typeof detail['command'] === 'string' ? detail['command'] : '';
    if (command === '') {
      return;
    }
    audit.append({
      type: AUDIT_ENTRY_EVENT,
      pluginId: 'base',
      taskId: typeof detail['taskId'] === 'string' ? detail['taskId'] : 'task-unknown',
      approvalId: '',
      kind: 'command',
      actor: event.memberId,
      payload: {
        command,
        paths: Array.isArray(detail['paths']) ? detail['paths'] : [],
        sessionId: event.sessionId,
        source: 'member',
      },
      at: Date.now(),
    });
  });

  const stopErrorHandlers = installProcessErrorHandlers(
    createRuntimeErrorGuard({
      unload: (pluginId: string, reason: string) => loader.unload(pluginId, reason),
      log: (message: string) => log.warn('base:errors', message),
    }),
  );

  // 打包版装的是 build/bundle 里的产物，改源码不该动跑着的产物：loader 说不用盯源码就不起热重载。
  const reloader = startHotReloader({
    hotReload: loader.hotReload,
    pluginsDir,
    onPluginChanged: (pluginId: string, file: string, kind) => {
      void (async () => {
        // 只有服务端文件变动才重建插件；界面与纯数据探针只换界面那一侧。
        if (kind === 'server') {
          await loader.reload(manifests, pluginId);
          loadedManifests = loader.loaded.map((entry) => entry.manifest);
        }
        broadcastPluginEvent(webSocketServer, {
          type: PLUGIN_HMR_EVENT,
          pluginId,
          file,
          kind,
        });
        broadcastPluginState(webSocketServer, pluginClientEntries(loadedManifests));
      })().catch((error: unknown) => {
        log.error('base:hmr', error);
      });
    },
  });
  // 监听准备好要扫完插件目录：不挡握手，窗口先用上，准备好之前的改动本来也只发生在开发时。
  void reloader?.ready.then(() => {
    log.warn(
      'base:startup',
      `插件改动监听就绪，再用 ${String(Math.round(performance.now() - lapAt))}ms`,
    );
  });

  // e2e 造崩点：装完插件、还没握手就退出。必须早于握手消息发出，否则壳会先收到握手，
  // 这一趟就被当成「起来了又崩」，不算降档的失败，降档路径也就测不到了。
  if (shouldCrashForTest(startMode)) {
    log.warn('base:start-mode', `测试造崩：${startMode} 档装完插件后直接退出。`);
    process.exit(TEST_CRASH_EXIT_CODE);
  }
  const slowest = [...loader.loadTimings]
    .sort((a, b) => b.ms - a.ms)
    .slice(0, 5)
    .map((item) => `${item.id} ${String(item.ms)}ms`)
    .join('、');
  log.warn(
    'base:startup',
    `基座启动用时 ${String(Math.round(performance.now() - bootStartedAt))}ms：${laps.join('，')}；装得最慢的插件：${slowest}`,
  );
  // 地址文件一写出去，外面（窗口壳、命令行、测试）就能找到基座并发信号让它退；HTTP /shutdown
  // 也从握手后就能进来。可关停流程要等用户插件装完才建得起来，中间发来的关停请求先记下，
  // 等入口接好再补跑一次，免得进程赖着不退。
  process.once('SIGTERM', () => {
    stopRequest.request();
  });
  // 任务中心管道归基座：MCP 连的就是这条管道，单独跑还是外壳带起都由基座开，
  // 命令经基座内部的插件通道转给任务中心插件，外壳不再另开一份。
  const pipe = await startTaskMcpPipe({
    manifests: () => manifests,
    loadedPluginIds,
    emit: (event, payload) => eventBridge.emit(event, payload),
    events: eventBridge,
    plugins: () => pluginClientEntries(loadedManifests),
  });
  if (pipe.kind === 'busy') {
    // 不同数据文件夹的另一个基座正占着同名管道（同数据文件夹的情况前面单实例锁已经拦了）：
    // 这一趟不抢，抛错走下面的失败记录、以 1 退出并写阶段失败文件，别让两个都以为自己在服务。
    throw new AppError('task-mcp-pipe-busy', 'MCP 管道已被另一个数据文件夹的基座占用');
  }
  const taskMcpPipe: BaseTaskMcpPipe = pipe.pipe;
  // 端口和令牌先落进按数据文件夹隔离的运行时文件：单独跑（后台服务）时没有窗口壳收握手，
  // 别的进程照这份文件就能找到基座；有 parentPort 时也照写一份，命令行和调试工具不用等壳转交。
  const runtimeAddressFile = runtimeAddressPath(dirs.root);
  // 窗口壳照 --data-dir（数据/缓存）那层读；MCP、命令行照 FENG_DATA_DIR（用户看到的数据文件夹）那层读。
  // 生产态两层不同，两边各写一份，客户端才拿得到管道和令牌；测试里两层是同一个，只写一份。
  const dataFolder = baseDataFolder(process.argv, process.env);
  const clientAddressFile = dataFolder === dirs.root ? null : runtimeAddressPath(dataFolder);
  // 程序目录统一成正斜杠、小写盘符：窗口照这份路径认出连的是哪套程序（比如旧后台）。
  const addressProgramRoot = programRoot
    .replace(/\\/gu, '/')
    .replace(/^([A-Za-z]):/u, (_, drive: string) => `${drive.toLowerCase()}:`);
  const startModeReason = summarizeStartModeReason(selection);
  const runtimeAddress = buildRuntimeAddress(
    started.port,
    token,
    addressProgramRoot,
    taskMcpPipe.path,
    {
      startMode,
      skippedPlugins: selection.skippedPlugins,
      startModeReason,
      lastGoodAt: selection.lastGoodAt,
      storeRecovery,
    },
  );
  writeRuntimeAddress(runtimeAddressFile, runtimeAddress);
  if (clientAddressFile !== null) writeRuntimeAddress(clientAddressFile, runtimeAddress);
  // 基座里派出去的子进程（任务中心的 MCP 服务、风成员）继承这份管道名，
  // 没设 FENG_DATA_DIR 的也照它连，不再按老算法算出一条没人听的管道。
  process.env['FENG_MCP_PIPE'] = taskMcpPipe.path;
  // 不管怎么退（关停、崩了、测试造崩）都删掉，免得下一个进程读到已经连不上的死地址。
  process.once('exit', () => {
    removeRuntimeAddress(runtimeAddressFile);
    if (clientAddressFile !== null) removeRuntimeAddress(clientAddressFile);
  });
  if (isStandaloneLaunch(process.argv)) {
    log.warn(
      'base:standalone',
      `基座单独启动：端口 ${String(started.port)}，地址写在 ${runtimeAddressFile}`,
    );
  }
  // 握手把档位和跳过清单一起报给壳，界面才知道这次是不是退到了更小的插件组。
  sendHandshake(started.port, token, {
    startMode,
    skippedPlugins: selection.skippedPlugins,
    startModeReason,
    lastGoodAt: selection.lastGoodAt,
    storeRecovery,
  });
  // 握手已经发出去，这一趟启动成功；阶段文件不再需要，失败详情也不该留到下一趟。
  clearStartupStage(startupStageFile);
  // 上一趟握手后出错留下的记录同样清掉：这一趟真出错会另写一份，不留旧原因骗壳。
  clearStartupFailure(startupFailureFile);
  startupSettled = true;
  // 慢插件（ACP 驱动等）握手后再装：单个失败由 loader 记日志并跳过，别的照装，不拖垮基座。
  scheduleDeferredPlugins(loader, startupGroups.deferred, {
    onLoaded: () => {
      loadedManifests = loader.loaded.map((entry) => entry.manifest);
      broadcastPluginState(webSocketServer, pluginClientEntries(loadedManifests));
    },
    onError: (error: unknown) => {
      log.error('base:deferred-plugins', error);
    },
  });
  // 只有 normal 档才记「上次可用配置」：握手之后才开始计时，稳定跑满才落盘；
  // 降档装出的残缺组合不许当基线，所以 last-good 与 safe 档一律不写。
  const cancelLastGoodWrite = scheduleLastGoodWrite({
    mode: startMode,
    configPath: lastGoodConfigPath(dirs.root),
    pluginsDir,
    // 基线记本次选中的全部插件，不是此刻已装的必需组。
    pluginIds: manifests.map((manifest) => manifest.id),
    onError: (error: unknown) => {
      log.error('base:start-mode', error);
    },
  });
  const userPlugins = createUserPluginManager({
    root: userPluginsDir,
    builtinIds: new Set(builtinManifests.map((manifest) => manifest.id)),
    loader,
    settings: () => ({
      approved: normalizeDisabledPluginIds(settings.get(USER_PLUGINS_APPROVED_SETTING_KEY)),
      disabled: normalizeDisabledPluginIds(settings.get(DISABLED_PLUGINS_SETTING_KEY)),
    }),
    enabled: startMode === 'normal',
    onStateChanged: () => {
      loadedManifests = loader.loaded.map((entry) => entry.manifest);
      broadcastPluginState(webSocketServer, pluginClientEntries(loadedManifests));
    },
    onClientChanged: (pluginId: string, file: string) => {
      broadcastPluginEvent(webSocketServer, {
        type: PLUGIN_HMR_EVENT,
        pluginId,
        file,
        kind: 'client',
      });
    },
    log: (message: string) => log.warn('base:user-plugins', message),
  });
  userPluginsHolder.current = userPlugins;
  await userPlugins.start();
  const shutdown = createShutdownHandler(
    started.server,
    (code) => {
      process.exit(code);
    },
    async () => {
      cancelLastGoodWrite();
      // 先停备份再关库：关库之后再动备份目录会撞上被占着的连接。
      backupTrigger.stop();
      await taskMcpPipe.close();
      await reloader?.close();
      await userPlugins.close();
      try {
        await loader.unloadAll('基座关闭');
      } catch (error: unknown) {
        // 卸载汇总错误不能挡住后面的内核释放与服务关闭。
        log.error('base:shutdown', error);
      }
      stopErrorHandlers();
      await kernel.dispose();
      closeWebSocketServer(webSocketServer);
      store.close();
    },
  );
  const gracefulStop = (): void => {
    void shutdown().catch((error: unknown) => {
      log.error('base:shutdown', error);
      process.exit(1);
    });
  };
  // utilityProcess 没有 stdin，壳改由 parentPort 发关停消息；SIGTERM 留给独立 Node 调试。
  const parentPort = (process as NodeJS.Process & { parentPort?: ParentPortLike | null })
    .parentPort;
  if (parentPort !== undefined && parentPort !== null) {
    watchParentPortForShutdown(parentPort, () => {
      stopRequest.request();
    });
  }
  // 关停流程到这儿才算装好：补跑之前接住的 HTTP /shutdown 或信号，只跑一次。
  stopRequest.attach(gracefulStop);
}

void main().catch((error: unknown) => {
  if (startupStageFile !== '') {
    if (startupSettled) {
      // 握手之后出错（如 userPlugins.start() 抛错）：阶段文件那时已经删了，另写一份失败记录，
      // 壳重拉耗尽停下时读它，把原因带进发给界面的状态。
      writeStartupFailure(startupFailureFile, startupStage, error);
    } else {
      writeStartupStage(startupStageFile, startupStage, error);
    }
  }
  log.error('base:main', error);
  process.exit(1);
});
