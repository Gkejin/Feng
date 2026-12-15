import { createServer, type Server, type Socket } from 'node:net';
import { hostname, userInfo } from 'node:os';
import {
  BASE_PLUGIN_EVENT_OWNERS,
  DISPATCH_NOTICE_EVENT,
  KNOWLEDGE_COMMAND_EVENT,
  KNOWLEDGE_STATE_EVENT,
  TASK_MCP_PIPE_ENV,
  TASK_MCP_PUSH_DISPATCH_NOTICE,
  isTaskMcpPipeBusyError,
  parseDispatchEvent,
  parsePluginEvent,
  resolveTaskMcpPipePath,
  serveTaskMcpConnection,
  sharedTaskMcpPushHub,
  taskMcpPipeBusyNote,
  type AnyPluginCommand,
  type PluginClientEntry,
  type PluginManifest,
  type TaskMcpKnowledgeCommand,
} from '@feng/contracts';
import { executePluginCommand } from './command-handler';
import { baseDataFolder, resolveDataDirs, runtimeAddressPath } from './data-dir';
import { log } from './log';
import { readRuntimeAddress } from './single-instance';

/**
 * 攒每个插件最近一条状态：回包时连同状态一起交给 MCP。键只来自 BASE_PLUGIN_EVENT_OWNERS 里的 /state，
 * 本来就有上限；这个数只是兜底。原先是 20：2026-12-15 加了「我的资源」后状态正好 21 种，最早进表的
 * 那种总被挤掉，派活确认读不到任务中心，风明明在做却报「20 秒内没留下任何记录」。
 */
const RECENT_STATE_LIMIT = 100;

/** 资料库插件不在时给用户的话：和界面上说的同一个说法。 */
const KNOWLEDGE_PLUGIN_ID = 'knowledge';
const KNOWLEDGE_NOT_ENABLED = '资料库插件没开：在设置的插件里打开它';
/** 查知识库要翻不少文件：等回执放宽到两分钟，和 plugins/dispatch/mcp/server.mjs 的 KNOWLEDGE_TIMEOUT_MS 一致。 */
const KNOWLEDGE_TIMEOUT_MS = 2 * 60 * 1000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 把等待时长写成给人看的话：满一分钟按分钟写，满一秒按秒写，再短按毫秒。 */
function waitText(ms: number): string {
  if (ms >= 60_000 && ms % 60_000 === 0) return `${String(ms / 60_000)} 分钟`;
  if (ms >= 1000) return `${String(Math.round(ms / 1000))} 秒`;
  return `${String(ms)} 毫秒`;
}

export interface BaseTaskMcpPipe {
  readonly path: string;
  close(): Promise<void>;
}

/** 起管道的结果：开起来了，或者同一条管道已经有别的后台在用。 */
export type StartBaseTaskMcpPipeResult =
  | { readonly kind: 'started'; readonly pipe: BaseTaskMcpPipe }
  | { readonly kind: 'busy'; readonly path: string };

export interface BaseTaskMcpPipeOptions {
  /** 已装插件的清单：命令只发给清单里的插件，和外壳走同一条规矩。 */
  readonly manifests: () => readonly PluginManifest[];
  /** 在跑的插件编号；基座按 loader.loaded 接进来，没接的老调用方按清单放行。 */
  readonly loadedPluginIds?: (() => ReadonlySet<string>) | undefined;
  /** 插件事件总线：命令往这里发，插件回的状态也从这里收。 */
  readonly emit: (event: string, payload: Record<string, unknown>) => void;
  readonly events: { on(event: string, listener: (payload: unknown) => void): () => void };
  /** 回包顺带交给 MCP 的插件列表。 */
  readonly plugins?: (() => readonly PluginClientEntry[]) | undefined;
  readonly path?: string | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  /** 管道请求的令牌；不给就从数据文件夹的运行时地址文件读（基座入口照地址写令牌）。 */
  readonly token?: string | undefined;
  /** 等资料库插件回执等多久；不给就两分钟，和 MCP 那边一致（测试用短一点）。 */
  readonly knowledgeTimeoutMs?: number | undefined;
}

/**
 * 管道名默认和外壳、命令行算的是同一个（主机 + 用户名 + 数据文件夹），给了 FENG_MCP_PIPE 就用它。
 * 带上数据文件夹：端到端测试的临时数据目录和用户自己的数据目录算出不同的管道名，
 * 两边的基座不会抢同一条管道（2026-12-02 查出来的）。
 */
export function currentBaseTaskMcpPipePath(dataRoot?: string): string {
  return resolveTaskMcpPipePath(
    process.env[TASK_MCP_PIPE_ENV],
    `${hostname()}\\${userInfo().username}`,
    dataRoot ?? baseDataRoot(),
  );
}

/** 这个基座自己的数据文件夹：命令行给的 --data-dir；读不到就 undefined（管道名退回老算法）。 */
function baseDataRoot(): string | undefined {
  try {
    return baseDataFolder(process.argv, process.env);
  } catch {
    return undefined;
  }
}

/**
 * 基座自己开任务中心管道：后台单独跑（--standalone）时 MCP 连的是这条管道，
 * 命令经基座内部的插件事件通道转给任务中心插件，不经过窗口壳。
 */
export async function startTaskMcpPipe(
  options: BaseTaskMcpPipeOptions,
): Promise<StartBaseTaskMcpPipeResult> {
  const platform = options.platform ?? process.platform;
  if (platform !== 'win32') {
    throw new Error('任务中心 MCP 管道只支持 Windows');
  }
  const path = options.path ?? currentBaseTaskMcpPipePath();
  const plugins = options.plugins ?? (() => []);
  const loadedPluginIds =
    options.loadedPluginIds ?? (() => new Set(options.manifests().map((manifest) => manifest.id)));
  const recentStates = new Map<string, unknown>();
  /** 契约解析不了的状态事件名：同一个名字只记一次警告，免得刷屏。 */
  const unparsedWarned = new Set<string>();
  const knowledgeTimeoutMs = options.knowledgeTimeoutMs ?? KNOWLEDGE_TIMEOUT_MS;
  /** 等资料库插件回执的那几条命令：发出去时放进来，回执到了或者超时再拿走。 */
  const pendingKnowledge = new Map<
    string,
    {
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  /** 新到的放到最后：超了上限挤掉的是最久没更新的那种，不是最早进表的那种。 */
  const rememberState = (name: string, value: unknown): void => {
    recentStates.delete(name);
    recentStates.set(name, value);
  };
  // 只收状态类事件：MCP 的 task_list 这些读的就是状态快照。
  const stopStates = Object.keys(BASE_PLUGIN_EVENT_OWNERS)
    .filter((name) => name.endsWith('/state'))
    .map((name) =>
      options.events.on(name, (payload: unknown) => {
        const event = parsePluginEvent(payload);
        if (event === null) {
          // 契约解析不了：记一行警告（同名只记一次），把原始状态照存，别让管道客户端一直拿旧快照。
          if (!unparsedWarned.has(name)) {
            unparsedWarned.add(name);
            log.warn('base:task-mcp-pipe', name + ' 契约解析不了，照存原样');
          }
          rememberState(name, payload);
        } else {
          if (event.type !== name) return;
          rememberState(name, event);
        }
        if (recentStates.size > RECENT_STATE_LIMIT) {
          const oldest = recentStates.keys().next().value;
          if (oldest !== undefined) recentStates.delete(oldest);
        }
      }),
    );
  // 派活通知：插件每发一条 dispatch/notice，照 t1286 的载荷转一帧 dispatch_notice 给管道订阅者。
  // 和外壳那条界面通道并行，互不顶替：界面照旧收事件，等任务中心的人收推送后去查一趟。
  const pushHub = sharedTaskMcpPushHub();
  stopStates.push(
    options.events.on(DISPATCH_NOTICE_EVENT, (payload: unknown) => {
      const event = parseDispatchEvent(payload);
      if (event?.type !== DISPATCH_NOTICE_EVENT) return;
      const taskId =
        isRecord(payload) && typeof payload['taskId'] === 'string' ? payload['taskId'] : '';
      pushHub.publish(TASK_MCP_PUSH_DISPATCH_NOTICE, {
        kind: event.kind,
        status: 'info',
        message: event.message,
        taskId,
        at: event.at,
      });
    }),
  );
  // 资料库插件把结果放在 knowledge/state 里，按 requestId 认领这一条，别的状态不碰。
  stopStates.push(
    options.events.on(KNOWLEDGE_STATE_EVENT, (payload: unknown) => {
      if (!isRecord(payload) || payload['type'] !== KNOWLEDGE_STATE_EVENT) return;
      const requestId = payload['requestId'];
      if (typeof requestId !== 'string' || requestId === '') return;
      const waiting = pendingKnowledge.get(requestId);
      if (waiting === undefined) return;
      pendingKnowledge.delete(requestId);
      clearTimeout(waiting.timer);
      if (payload['ok'] === false) {
        const error = payload['error'];
        waiting.reject(
          new Error(typeof error === 'string' && error !== '' ? error : KNOWLEDGE_NOT_ENABLED),
        );
        return;
      }
      waiting.resolve(payload['result']);
    }),
  );
  const stopListening = (): void => {
    for (const stop of stopStates.splice(0)) stop();
  };

  /** 地址文件比管道晚写一点：每条连接来时再读，拿到的就是这趟基座的令牌。 */
  const expectedToken = (): string | undefined => {
    if (options.token !== undefined) return options.token;
    try {
      return readRuntimeAddress(runtimeAddressPath(resolveDataDirs(process.argv).root))?.token;
    } catch {
      return undefined;
    }
  };

  let sequence = 0;
  /** 发一条插件命令，等插件把状态回出来：回包形状和外壳那条通道一样。 */
  const sendCommand = (command: unknown): Promise<unknown> => {
    sequence += 1;
    const requestId = `pipe-${String(sequence)}`;
    return new Promise((resolve, reject) => {
      void executePluginCommand(
        { ...(command as Record<string, unknown>), requestId } as unknown as AnyPluginCommand,
        {
          manifests: options.manifests,
          loadedPluginIds,
          emit: options.emit,
          // 管道只放行任务中心这几条 plugin:event，装卸插件的命令进不来，这里给空实现。
          load: () => Promise.resolve(),
          unload: () => Promise.resolve(),
          entries: plugins,
          reply: (entries, id, error) => {
            if (id !== requestId) return;
            if (error === undefined) {
              resolve({ plugins: entries, states: Object.fromEntries(recentStates) });
            } else {
              reject(new Error(error.message));
            }
          },
        },
      );
    });
  };

  /**
   * 查知识库、读原文：基座自己答不了，转给资料库插件，回执按 requestId 认领。
   * 插件不在清单或没装载时不等超时，直接说插件没开。
   * onRequest 把这一条的请求号报给调用方：连接级收尾要拿它找到自己这条查询。
   */
  const knowledge = (
    command: TaskMcpKnowledgeCommand,
    onRequest?: (requestId: string) => void,
  ): Promise<unknown> =>
    new Promise((resolve, reject) => {
      if (!options.manifests().some((manifest) => manifest.id === KNOWLEDGE_PLUGIN_ID)) {
        reject(new Error(KNOWLEDGE_NOT_ENABLED));
        return;
      }
      sequence += 1;
      const requestId = `knowledge-${String(sequence)}`;
      onRequest?.(requestId);
      const timer = setTimeout(() => {
        pendingKnowledge.delete(requestId);
        reject(new Error(`等资料库插件回话超时（等了 ${waitText(knowledgeTimeoutMs)}）`));
      }, knowledgeTimeoutMs);
      pendingKnowledge.set(requestId, { resolve, reject, timer });
      void executePluginCommand(
        {
          type: 'plugin:event',
          pluginId: KNOWLEDGE_PLUGIN_ID,
          event: KNOWLEDGE_COMMAND_EVENT,
          payload: { op: 'mcp', command, requestId },
          requestId,
        } as unknown as AnyPluginCommand,
        {
          manifests: options.manifests,
          loadedPluginIds,
          emit: options.emit,
          load: () => Promise.resolve(),
          unload: () => Promise.resolve(),
          entries: plugins,
          // 插件不在清单、还没装载：命令根本没送到，当场把话改成「插件没开」，别让人干等到超时。
          reply: (_entries, id, error) => {
            if (id !== requestId || error === undefined) return;
            const waiting = pendingKnowledge.get(requestId);
            if (waiting === undefined) return;
            pendingKnowledge.delete(requestId);
            clearTimeout(waiting.timer);
            waiting.reject(new Error(KNOWLEDGE_NOT_ENABLED));
          },
        },
      );
    });

  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.setEncoding('utf8');
    // 这条连接发出的资料库查询请求号：连接一断，这些查询当场拒掉、清定时器、删表项。
    const connectionKnowledgeIds = new Set<string>();
    serveTaskMcpConnection(
      socket,
      {
        sendCommand,
        knowledge: (command) =>
          knowledge(command, (requestId) => connectionKnowledgeIds.add(requestId)),
      },
      expectedToken(),
      pushHub,
    );
    socket.on('close', () => {
      sockets.delete(socket);
      for (const requestId of connectionKnowledgeIds) {
        const waiting = pendingKnowledge.get(requestId);
        if (waiting === undefined) continue;
        clearTimeout(waiting.timer);
        pendingKnowledge.delete(requestId);
        waiting.reject(new Error('任务中心连接断了，这条资料库查询取消'));
      }
      connectionKnowledgeIds.clear();
    });
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, () => {
        server.off('error', reject);
        resolve();
      });
    });
  } catch (error) {
    stopListening();
    if (isTaskMcpPipeBusyError(error)) {
      // 不静默成功：记一行，交给调用方决定退不退（单独跑时以 0 退出，不跟别的后台抢）。
      log.warn('base:task-mcp-pipe', taskMcpPipeBusyNote(path));
      return { kind: 'busy', path };
    }
    throw error;
  }
  log.warn('base:task-mcp-pipe', `任务中心管道已开：${path}`);
  return {
    kind: 'started',
    pipe: {
      path,
      async close() {
        stopListening();
        // 还在等回执的当场拒掉：管道都关了，再等也没有回音。
        for (const waiting of pendingKnowledge.values()) {
          clearTimeout(waiting.timer);
          waiting.reject(new Error('任务中心管道关了，没等到资料库插件的回执'));
        }
        pendingKnowledge.clear();
        for (const socket of sockets) socket.destroy();
        sockets.clear();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      },
    },
  };
}
