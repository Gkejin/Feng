import { AsyncLocalStorage } from 'node:async_hooks';

export type PluginErrorKind = 'unhandledRejection' | 'uncaughtException';

export type PluginErrorHandler = (
  pluginId: string | null,
  error: unknown,
  kind: PluginErrorKind,
) => void;

const pluginScope = new AsyncLocalStorage<string>();

export function currentPluginId(): string | null {
  return pluginScope.getStore() ?? null;
}

export function runWithPlugin<T>(pluginId: string, operation: () => T): T {
  return pluginScope.run(pluginId, operation);
}

export function createUnhandledRejectionHandler(
  onError: PluginErrorHandler,
): (reason: unknown) => void {
  return (reason: unknown): void => {
    onError(currentPluginId(), reason, 'unhandledRejection');
  };
}

export function createUncaughtExceptionHandler(
  onError: PluginErrorHandler,
): (error: Error) => void {
  return (error: Error): void => {
    onError(currentPluginId(), error, 'uncaughtException');
  };
}

export function installProcessErrorHandlers(onError: PluginErrorHandler): () => void {
  const onRejection = createUnhandledRejectionHandler(onError);
  const onException = createUncaughtExceptionHandler(onError);
  process.on('unhandledRejection', onRejection);
  process.on('uncaughtException', onException);
  return () => {
    process.off('unhandledRejection', onRejection);
    process.off('uncaughtException', onException);
  };
}

export interface RuntimeErrorGuardOptions {
  unload: (pluginId: string, reason: string) => Promise<boolean>;
  log: (message: string) => void;
}

/** 运行期出错只卸出事的那个插件；归因不到插件的错误只记日志，不动别的插件。 */
export function createRuntimeErrorGuard(options: RuntimeErrorGuardOptions): PluginErrorHandler {
  return (pluginId: string | null, error: unknown, kind: PluginErrorKind): void => {
    const kindText = kind === 'unhandledRejection' ? '未处理拒绝' : '未捕获异常';
    if (pluginId === null) {
      options.log(`基座自身的${kindText}：${String(error)}`);
      return;
    }
    options.log(`插件 ${pluginId} 运行期${kindText}：${String(error)}，只卸这个插件。`);
    void options.unload(pluginId, '运行期错误').catch((unloadError: unknown) => {
      options.log(`插件 ${pluginId} 因运行期错误卸载时没卸干净：${String(unloadError)}`);
    });
  };
}
