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
  readonly load: (manifests: readonly PluginManifest[], pluginId: string) => Promise<void>;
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
    if (command.type === 'acp:command') {
      deps.emit(ACP_COMMAND_EVENT, {
        ...command.payload,
        type: ACP_COMMAND_EVENT,
        pluginId: command.pluginId,
        requestId: command.requestId,
      });
    } else if (command.type === 'plugin:event') {
      deps.emit(command.event, command.payload);
    } else if (command.type === 'plugin:load') {
      await deps.load(deps.manifests(), command.pluginId);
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
