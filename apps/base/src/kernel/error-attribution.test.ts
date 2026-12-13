import { describe, expect, it } from 'vitest';
import {
  createRuntimeErrorGuard,
  createUncaughtExceptionHandler,
  createUnhandledRejectionHandler,
  currentPluginId,
  runWithPlugin,
} from './error-attribution';

describe('插件错误归因', () => {
  it('异步边界之后仍能找到插件 id', async () => {
    expect(currentPluginId()).toBeNull();
    await runWithPlugin('sample-panel', async () => {
      await Promise.resolve();
      expect(currentPluginId()).toBe('sample-panel');
    });
    expect(currentPluginId()).toBeNull();
  });

  it('定时器回调也带着插件 id', async () => {
    const seen: (string | null)[] = [];
    runWithPlugin('sample-panel', () => {
      setTimeout(() => seen.push(currentPluginId()), 0);
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    expect(seen).toEqual(['sample-panel']);
  });

  it('未处理拒绝按当前插件归因，不丢给别的插件', () => {
    const seen: string[] = [];
    const onError = createUnhandledRejectionHandler((pluginId) => {
      if (pluginId !== null) {
        seen.push(pluginId);
      }
    });

    runWithPlugin('bad-plugin', () => {
      onError(new Error('定时器里炸了'));
    });
    onError(new Error('基座自己的错误'));

    expect(seen).toEqual(['bad-plugin']);
  });

  it('未捕获异常同样归因', () => {
    let seen: string | null = '未调用';
    const onError = createUncaughtExceptionHandler((pluginId) => {
      seen = pluginId;
    });
    runWithPlugin('bad-plugin', () => {
      onError(new Error('boom'));
    });
    expect(seen).toBe('bad-plugin');
  });
});

describe('createRuntimeErrorGuard', () => {
  it('只卸出事的那个插件，基座自身的错误不卸任何插件', async () => {
    const unloaded: string[] = [];
    const logs: string[] = [];
    const guard = createRuntimeErrorGuard({
      unload: (pluginId: string) => {
        unloaded.push(pluginId);
        return Promise.resolve(true);
      },
      log: (message: string) => logs.push(message),
    });
    const onRejection = createUnhandledRejectionHandler(guard);

    runWithPlugin('bad-plugin', () => {
      onRejection(new Error('boom'));
    });
    onRejection(new Error('基座自己的错误'));
    await new Promise<void>((resolve) => setTimeout(resolve, 20));

    expect(unloaded).toEqual(['bad-plugin']);
    expect(logs.join('\n')).toContain('只卸这个插件');
    expect(logs.join('\n')).toContain('基座自身');
  });
});
