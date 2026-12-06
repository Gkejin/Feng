import {
  ACP_COMMAND_EVENT,
  AppError,
  type AnyPluginCommand,
  type CommandFailure,
  type PluginClientEntry,
  type PluginManifest,
} from '@feng/contracts';
import { log, redactSecrets, type Log } from './log';

export interface CommandHandlerDeps {
  readonly manifests: () => readonly PluginManifest[];
  readonly emit: (event: string, payload: Record<string, unknown>) => void;
  readonly load: (manifests: readonly PluginManifest[], pluginId: string) => Promise<unknown>;
  readonly unload: (pluginId: string, reason: string) => Promise<void>;
  readonly entries: () => readonly PluginClientEntry[];
  readonly reply: (
    plugins: readonly PluginClientEntry[],
    requestId: string,
    error?: CommandFailure,
  ) => void;
  readonly logger?: Log;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 插件处理命令是同步 emit：超过这个毫秒数就说明事件循环被这条命令占住了，基座日志记一行警告。 */
const SLOW_COMMAND_MS = 500;

/** payload 里的 op、action 用来对上是哪条命令；没有就不写，免得日志里出现 op=undefined。 */
function payloadTag(payload: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const key of ['op', 'action'] as const) {
    const value = payload[key];
    if (typeof value === 'string' && value !== '') {
      parts.push(`${key}=${value}`);
    }
  }
  return parts.length === 0 ? '' : `（${parts.join(' ')}）`;
}

/**
 * 同步 emit 插件事件：插件处理函数忙多久，基座的事件循环就被占多久。
 * 超过 SLOW_COMMAND_MS 就在基座日志记一行警告，事后能从日志直接看出是哪条命令卡住了。
 */
function emitTimed(
  deps: CommandHandlerDeps,
  logger: Log,
  pluginId: string,
  event: string,
  payload: Record<string, unknown>,
): void {
  const startedAt = performance.now();
  deps.emit(event, payload);
  const elapsed = performance.now() - startedAt;
  if (elapsed > SLOW_COMMAND_MS) {
    logger.warn(
      'base:command',
      `插件 ${pluginId} 处理事件 ${event}${payloadTag(payload)} 用了 ${Math.round(elapsed)} 毫秒（超过 ${SLOW_COMMAND_MS} 毫秒），事件循环被这条命令占住了。`,
    );
  }
}

/** 要插件真在跑才有回应的命令：插件没加载时没人回状态，界面只能空等到超时。 */
function needsLoadedPlugin(command: AnyPluginCommand): boolean {
  return command.type === 'plugin:event' || command.type === 'acp:command';
}

/**
 * 插件在不在跑，看的是 loader.loaded：基座把 loaded 的清单映射成 entries 传进来，这里查的就是它。
 * 没声明界面的插件不会出现在 entries 里，据此看不出来，按放行处理（装不装由 loader 自己判断）。
 */
function isLoadedPlugin(command: AnyPluginCommand, deps: CommandHandlerDeps): boolean {
  const manifest = deps.manifests().find((item) => item.id === command.pluginId);
  const client: string | undefined = manifest?.client;
  if (client === undefined || client === '') return true;
  return deps.entries().some((entry) => entry.pluginId === command.pluginId);
}

export function toCommandFailure(error: unknown): CommandFailure {
  if (error instanceof AppError) {
    return { code: error.code, message: redactSecrets(error.message) };
  }
  if (
    isRecord(error) &&
    typeof error['code'] === 'string' &&
    error['code'] !== '' &&
    typeof error['message'] === 'string' &&
    error['message'] !== ''
  ) {
    return {
      code: error['code'],
      message: redactSecrets(error['message']),
    };
  }
  const raw = error instanceof Error ? error.message : String(error);
  return { code: 'COMMAND_FAILED', message: redactSecrets(raw) };
}

/** 命令无论成败都按 requestId 回一次状态；失败另带脱敏后的码与文案。 */
export async function executePluginCommand(
  command: AnyPluginCommand,
  deps: CommandHandlerDeps,
): Promise<void> {
  const logger = deps.logger ?? log;
  try {
    const allowed = deps.manifests().some((manifest) => manifest.id === command.pluginId);
    if (!allowed) {
      throw new AppError('PLUGIN_NOT_FOUND', `插件「${command.pluginId}」不在清单里，命令没执行。`);
    }
    // 没加载的插件收不到命令、也不会回状态：先按失败回包，别让界面干等超时。
    if (needsLoadedPlugin(command) && !isLoadedPlugin(command, deps)) {
      throw new AppError(
        'PLUGIN_NOT_LOADED',
        `插件「${command.pluginId}」还没加载，命令没送到，先启动它再重试。`,
      );
    }
    if (command.type === 'acp:command') {
      emitTimed(deps, logger, command.pluginId, ACP_COMMAND_EVENT, {
        ...command.payload,
        type: ACP_COMMAND_EVENT,
        pluginId: command.pluginId,
        requestId: command.requestId,
      });
    } else if (command.type === 'plugin:event') {
      emitTimed(deps, logger, command.pluginId, command.event, command.payload);
    } else if (command.type === 'plugin:load') {
      const loaded = await deps.load(deps.manifests(), command.pluginId);
      // loader 在停用清单里或清单找不到时回 null，别当成装好了。
      if (loaded === null) {
        throw new AppError(
          'PLUGIN_LOAD_FAILED',
          `插件「${command.pluginId}」没装成功：可能在停用清单里，先启用它再试。`,
        );
      }
    } else {
      await deps.unload(command.pluginId, '壳侧命令');
    }
    deps.reply(deps.entries(), command.requestId);
  } catch (error: unknown) {
    const failure = toCommandFailure(error);
    logger.error(
      'base:command',
      `插件 ${command.pluginId} 的命令失败（${failure.code}）：${failure.message}`,
    );
    deps.reply(deps.entries(), command.requestId, failure);
  }
}
