import type { Context, Fiber } from '@deepseek-ai/cordis';
import { withPluginSource, type PluginHost, type PluginManifestLike } from '@feng/contracts';
import { createPluginCapabilities, type PluginCapabilities } from '../capabilities';
import { runWithPlugin } from '../error-attribution';
import { log as baseLog } from '../../log';
import {
  createPluginResources,
  createResourceLedger,
  type PluginResources,
} from '../resource-ledger';
import type { SlotService } from '../services';
import {
  HOST_CALL_TIMEOUT_MS,
  HOST_DISPOSE_BUDGET_MS,
  HOST_FIBER_DISPOSE_TIMEOUT_MS,
  HOST_START_TIMEOUT_MS,
  budgetLeft,
  withTimeout,
} from '../with-timeout';

export interface InProcessHostOptions {
  readonly pluginId: string;
  readonly ctx: Context;
  readonly inject: readonly string[];
  readonly provide: readonly string[];
  readonly slots: SlotService;
  readonly pluginDir: string;
  readonly dataDir: string;
  /** 基座从清单展开好的只读路径，同进程宿主直接复用。 */
  readonly readonlyAllow?: readonly string[];
  /** loader 组装好的本插件能力；直接调用本宿主时可省略，这里按目录补一份。 */
  readonly capabilities?: PluginCapabilities;
  readonly apply: (ctx: Context, resources: PluginResources) => unknown;
  readonly log?: (message: string) => void;
  /** 首装 10 秒；loader 的全批重装传 30 秒。 */
  readonly startTimeoutMs?: number;
}

/** 同进程兜底：插件仍与基座同进程；作为单测路径与 spike 判定不切时的默认实现。 */
export function createInProcessPluginHost(options: InProcessHostOptions): PluginHost {
  let fiber: Fiber | null = null;
  let lateFiber: Promise<Fiber | null> | null = null;
  let takenOver = false;
  const log = options.log ?? ((message: string): void => baseLog.warn('base:host', message));
  const ledger = createResourceLedger(options.pluginId, log);
  const crashHandlers = new Set<(error: unknown) => void>();
  // 插件上下文在 cordis 的 apply 回调里才出现；能力对象按插件/目录绑好，别让插件碰到全局 fs。
  /**
   * 首装超时后由 loader 在全批结束时调用：晚到的 fiber 若已落地就接管，
   * 否则等它落地；这里的等待按 loader 给的重装预算另算。
   */
  async function takeOverLateStart(): Promise<Fiber | null> {
    if (fiber !== null || lateFiber === null) {
      return fiber;
    }
    takenOver = true;
    const late = await lateFiber;
    if (late !== null) {
      fiber = late;
    }
    lateFiber = null;
    return fiber;
  }

  const capabilities =
    options.capabilities ??
    createPluginCapabilities(options.pluginId, {
      pluginDir: options.pluginDir,
      dataDir: options.dataDir,
      ...(options.readonlyAllow === undefined ? {} : { readonlyAllow: options.readonlyAllow }),
    });

  /** 收回插件已经登记到内核账上的资源；这里抛的错只记日志，装载本身的错更要往外抛。 */
  function releaseRegistered(): Promise<void> {
    return ledger
      .releaseAll({ deadlineAt: Date.now() + HOST_DISPOSE_BUDGET_MS })
      .catch((error: unknown): void => {
        log(`插件 ${options.pluginId} 装载失败后的资源回收没做干净：${String(error)}`);
      });
  }

  const host: PluginHost & { takeOverLateStart(): Promise<Fiber | null> } = {
    pluginId: options.pluginId,
    takeOverLateStart,
    async start(manifest: PluginManifestLike): Promise<void> {
      const pending = Promise.resolve(
        runWithPlugin(manifest.id, () =>
          options.ctx.plugin({
            name: manifest.id,
            provide: manifest.provides.map((name: string) => `${manifest.id}:${name}`),
            inject: [...options.inject],
            apply: (pluginCtx: Context) => {
              // cordis 的 context proxy 不让直接 set 未 provide 的属性；extend 生成带自身
              // 属性的子 context，插件 apply 拿到它就有 fs/db/net，父 context 不受影响。
              const scopedCtx = pluginCtx.extend({
                ...capabilities,
                emit(event: string, payload: unknown): void {
                  (
                    pluginCtx as unknown as {
                      emit(event: string, payload: unknown): void;
                    }
                  ).emit(event, withPluginSource(payload, manifest.id));
                },
              });
              const resources = createPluginResources(ledger, {
                slots: options.slots,
                ctx: pluginCtx,
                pluginDir: options.pluginDir,
                dataDir: options.dataDir,
              });
              return options.apply(scopedCtx, resources);
            },
          }),
        ),
      );
      try {
        fiber = await withTimeout(
          pending,
          options.startTimeoutMs ?? HOST_START_TIMEOUT_MS,
          `插件 ${manifest.id} 装载`,
        );
      } catch (error: unknown) {
        // 装载失败或超时，插件已经拿走的端口、定时器、句柄都要收回，不能留在内核里。
        await releaseRegistered();
        // 晚到的 fiber 暂存在这里：loader 来得及在重试前接住并接管，接不住就地释放，
        // 免得同进程里叠出第二份定时器、端口或服务。
        lateFiber = pending.then(
          (late) => {
            if (takenOver) {
              return late;
            }
            void Promise.resolve()
              .then(() => late.dispose())
              .finally(() => {
                void releaseRegistered();
              });
            return null;
          },
          (): Promise<Fiber | null> => Promise.resolve(null),
        );
        throw error;
      }
    },
    async invoke(channel: string, payload?: unknown): Promise<unknown> {
      const active = fiber;
      if (active === null) {
        throw new Error(`插件 ${options.pluginId} 还没装载，不能调用 ${channel}`);
      }
      return withTimeout(
        Promise.resolve().then(() => {
          if (channel === 'ping') {
            return { pluginId: options.pluginId, ok: true };
          }
          if (channel === 'effects') {
            return active.getEffects();
          }
          if (channel === 'resources') {
            return { pluginId: options.pluginId, counts: ledger.counts() };
          }
          if (channel === 'echo') {
            return payload;
          }
          throw new Error(`插件 ${options.pluginId} 不支持的调用：${channel}`);
        }),
        HOST_CALL_TIMEOUT_MS,
        `插件 ${options.pluginId} 调用 ${channel}`,
      );
    },
    /**
     * 资源回收与 cordis fiber 释放两件事都要做，前一项失败不能跳过后一项；
     * 整轮不超过 HOST_DISPOSE_BUDGET_MS，给壳侧 3 秒强杀留出余量。
     */
    async dispose(): Promise<void> {
      const active = fiber;
      fiber = null;
      const deadlineAt = Date.now() + HOST_DISPOSE_BUDGET_MS;
      const errors: Error[] = [];
      const collect = (error: unknown): void => {
        if (error instanceof AggregateError) {
          for (const item of error.errors) {
            errors.push(item instanceof Error ? item : new Error(String(item)));
          }
          return;
        }
        errors.push(error instanceof Error ? error : new Error(String(error)));
      };

      try {
        await ledger.releaseAll({ deadlineAt });
      } catch (error: unknown) {
        collect(error);
      }

      if (active !== null) {
        const ms = budgetLeft(deadlineAt, HOST_FIBER_DISPOSE_TIMEOUT_MS);
        if (ms <= 0) {
          collect(new Error(`插件 ${options.pluginId} 卸载预算用完，cordis fiber 没等到释放`));
        } else {
          try {
            await withTimeout(
              Promise.resolve(active.dispose()),
              ms,
              `插件 ${options.pluginId} 卸载`,
            );
          } catch (error: unknown) {
            collect(error);
          }
        }
      }

      if (errors.length > 0) {
        throw new AggregateError(
          errors,
          `插件 ${options.pluginId} 有 ${errors.length} 项没回收干净`,
        );
      }
    },
    onCrash(handler: (error: unknown) => void): () => void {
      crashHandlers.add(handler);
      return () => {
        crashHandlers.delete(handler);
      };
    },
  };
  return host;
}

export async function disposeHostsOrThrow(
  hosts: readonly PluginHost[],
  log: (message: string) => void,
): Promise<void> {
  const errors: Error[] = [];
  for (const host of [...hosts].reverse()) {
    try {
      await host.dispose();
    } catch (error: unknown) {
      const wrapped = error instanceof Error ? error : new Error(String(error));
      errors.push(wrapped);
      log(`插件 ${host.pluginId} 卸载失败：${wrapped.message}`);
    }
  }
  if (errors.length > 0) {
    throw new AggregateError(errors, `${errors.length} 个插件卸载失败`);
  }
}
