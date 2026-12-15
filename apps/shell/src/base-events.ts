import {
  AppError,
  parsePluginEvent,
  parsePluginStateMessage,
  parseSettingsChange,
  TOKEN_HEADER,
  type AcpPluginCommand,
  type AnyPluginCommand,
  type PluginClientEntry,
  type PluginEvent,
  type SettingsView,
} from '@feng/contracts';
import { redact } from '@feng/redact';
import { WebSocket } from 'ws';

export const HOST_CONNECTION_CHANNEL = 'host:connection-change';
export const HOST_PLUGINS_CHANNEL = 'host:plugins-change';
export const HOST_PLUGIN_CONTROL_CHANNEL = 'host:control-plugin';
/** S15：插件命令失败按 requestId 回包后，单独推给界面出顶部横幅。 */
export const HOST_PLUGIN_ERROR_CHANNEL = 'host:plugin-command-error';

export interface PluginCommandErrorView {
  readonly code: string;
  readonly message: string;
  readonly cause: unknown;
  readonly action: 'plugin:load' | 'plugin:unload';
  readonly pluginId: string;
}
export const HOST_PLUGIN_HMR_CHANNEL = 'host:plugin-hmr';
export const HOST_SETTINGS_CHANNEL = 'host:settings-change';
export type PluginControlAction = 'plugin:load' | 'plugin:unload';
export type ShellCommand =
  | { type: PluginControlAction; pluginId: string }
  | Omit<Extract<AnyPluginCommand, { type: 'plugin:event' }>, 'requestId'>
  | (Omit<AcpPluginCommand, 'requestId' | 'pluginId'> & { pluginId: 'dispatch' });

const RETRY_DELAY_MS = 500;
const COMMAND_TIMEOUT_MS = 3000;
/**
 * 基座收单条消息的上限（apps/base/src/request-guard.ts 的 MAX_WS_PAYLOAD_BYTES）：超了基座按协议
 * 断开整条连接，所有插件跟着掉线、在等的命令全部超时。壳这边发之前先量，超了当场报错不发。
 */
export const BASE_MESSAGE_MAX_BYTES = 64 * 1024;

/** 超了上限时给界面的话：说清多大、上限多少，连接没断。 */
export function tooLargeText(bytes: number): string {
  const kb = (value: number): string => String(Math.ceil(value / 1024));
  return `这条内容太大（约 ${kb(bytes)}KB），超过和基座之间单条 ${kb(BASE_MESSAGE_MAX_BYTES)}KB 的上限，没发出去；删短一点或分几次再发`;
}

export function toCommandError(error: unknown): AppError {
  if (error instanceof AppError) {
    return error;
  }
  const code = (error as Record<string, unknown>)['code'];
  const message = (error as Record<string, unknown>)['message'];
  if (typeof code === 'string' && code !== '' && typeof message === 'string' && message !== '') {
    return new AppError(code, `[${code}] ${message}`);
  }
  const detail = error instanceof Error ? error.message : String(error);
  return new AppError('COMMAND_FAILED', `[COMMAND_FAILED] ${detail}`);
}

/** 推给界面之前打码：字符串全部过 redact，嵌套的 cause 也递归处理，原文不进界面。 */
function redactValue(value: unknown): unknown {
  if (typeof value === 'string') return redact(value);
  if (Array.isArray(value)) return value.map((item: unknown) => redactValue(item));
  if (typeof value === 'object' && value !== null) {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) result[key] = redactValue(item);
    return result;
  }
  return value;
}

export interface BaseEventController {
  close: () => void;
  sendCommand: (command: ShellCommand, timeoutMs?: number) => Promise<readonly PluginClientEntry[]>;
  sendCommandWithState: (
    command: ShellCommand,
    timeoutMs?: number,
  ) => Promise<{ plugins: readonly PluginClientEntry[]; states: Record<string, unknown> }>;
}

export function connectBaseEvents(
  port: number,
  token: string,
  onChange: (connected: boolean) => void,
  onPlugins: (plugins: readonly PluginClientEntry[]) => void = () => undefined,
  onEvent: (event: PluginEvent) => void = () => undefined,
  onSettings: (view: SettingsView) => void = () => undefined,
  onCommandError: (error: PluginCommandErrorView) => void = () => undefined,
): BaseEventController {
  let stopped = false;
  let socket: WebSocket | null = null;
  /** 上次报出去的插件列表；每次连上清空，连上后的第一份照报。 */
  let reportedPlugins: string | null = null;
  let retryTimer: NodeJS.Timeout | null = null;
  let sequence = 0;
  const recentStates = new Map<string, unknown>();
  const pending = new Map<
    string,
    {
      resolve: (reply: {
        plugins: readonly PluginClientEntry[];
        states: Record<string, unknown>;
      }) => void;
      reject: (error: unknown) => void;
      timer: NodeJS.Timeout;
      command: ShellCommand;
    }
  >();

  function connect(): void {
    if (stopped) {
      return;
    }
    const candidate = new WebSocket(`ws://127.0.0.1:${port}/events`, {
      headers: { [TOKEN_HEADER]: token },
    });
    socket = candidate;
    candidate.on('open', () => {
      reportedPlugins = null;
      recentStates.clear();
      onChange(true);
    });
    candidate.on('message', (data: Buffer | string) => {
      let raw: unknown;
      try {
        raw = JSON.parse(data.toString()) as unknown;
      } catch {
        return;
      }
      const message = parsePluginStateMessage(raw);
      if (message !== null) {
        // 每条命令的回包都顺带一份插件列表；列表没变就不往外报，免得界面把回包当成「插件变了」，
        // 每发一条命令就重拉一遍插槽，拉到基座限流、拿 429 的回包去渲染。
        const key = JSON.stringify(message.plugins);
        if (key !== reportedPlugins) {
          reportedPlugins = key;
          onPlugins(message.plugins);
        }
        if (message.requestId === null) {
          return;
        }
        const waiter = pending.get(message.requestId);
        if (waiter !== undefined) {
          clearTimeout(waiter.timer);
          pending.delete(message.requestId);
          if (message.error === undefined) {
            waiter.resolve({ plugins: message.plugins, states: Object.fromEntries(recentStates) });
          } else {
            const failure = toCommandError(message.error);
            const action =
              waiter.command.type === 'plugin:load' || waiter.command.type === 'plugin:unload'
                ? waiter.command.type
                : 'plugin:load';
            const rawCause = (raw as { error?: { cause?: unknown } }).error?.cause;
            onCommandError({
              code: failure.code,
              message: redact(failure.message),
              cause: redactValue(rawCause),
              action,
              pluginId: waiter.command.pluginId,
            });
            waiter.reject(failure);
          }
        }
        return;
      }
      const event = parsePluginEvent(raw);
      if (event !== null) {
        if (event.type.endsWith('/state')) {
          // 先删再放：放到最后，超了上限挤掉的是最久没更新的那种（原先挤掉最早进表的，状态种类过 20 就总丢一种）。
          recentStates.delete(event.type);
          recentStates.set(event.type, event);
          if (recentStates.size > 100) {
            const oldest = recentStates.keys().next().value;
            if (oldest !== undefined) recentStates.delete(oldest);
          }
        }
        onEvent(event);
        return;
      }
      const settingsChange = parseSettingsChange(raw);
      if (settingsChange !== null) {
        onSettings(settingsChange.view);
      }
    });
    candidate.on('close', () => {
      if (socket === candidate) {
        socket = null;
        onChange(false);
      }
      if (!stopped) {
        retryTimer = setTimeout(connect, RETRY_DELAY_MS);
      }
    });
    candidate.on('error', () => {
      candidate.terminate();
    });
  }

  connect();

  const sendCommandWithState: BaseEventController['sendCommandWithState'] = (
    command,
    timeoutMs = COMMAND_TIMEOUT_MS,
  ) => {
    const active = socket;
    if (active?.readyState !== WebSocket.OPEN) {
      return Promise.reject(new AppError('BASE_NOT_READY', '基座连接还没就绪，插件命令发不出去。'));
    }
    sequence += 1;
    const requestId = `plugin-${sequence}`;
    const text = JSON.stringify({ ...command, requestId });
    const bytes = Buffer.byteLength(text, 'utf8');
    if (bytes > BASE_MESSAGE_MAX_BYTES) {
      return Promise.reject(new AppError('COMMAND_TOO_LARGE', tooLargeText(bytes)));
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(requestId);
        reject(
          new AppError('COMMAND_TIMEOUT', `插件命令超时：${command.type} ${command.pluginId}`),
        );
      }, timeoutMs);
      pending.set(requestId, { resolve, reject, timer, command });
      active.send(text);
    });
  };

  return {
    close: () => {
      stopped = true;
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      for (const waiter of pending.values()) {
        clearTimeout(waiter.timer);
        waiter.reject(new AppError('BASE_DISCONNECTED', '基座连接已关闭，插件命令没发出去。'));
      }
      pending.clear();
      socket?.terminate();
      socket = null;
    },
    sendCommandWithState,
    sendCommand: async (command, timeoutMs = COMMAND_TIMEOUT_MS) =>
      (await sendCommandWithState(command, timeoutMs)).plugins,
  };
}
