import {
  EXTERNAL_PATH_SETTING_KEYS,
  encodeExternalPath,
  resolveExternalPath,
  type ResolvedExternalPath,
  type SettingsView,
} from '@feng/contracts';
import type { SetManyResult, SettingResult, SettingsService } from '@feng/store';

export interface ExternalPathOptions {
  /** 程序文件夹：外部路径按它所在的盘和位置解析。 */
  readonly programRoot: string;
  readonly exists: (path: string) => boolean;
  /** 哪些设置项存的是外部路径；默认取契约里那张表。 */
  readonly keys?: readonly string[];
}

/** 写外部路径时多给的一项：快照恢复要放回去的目录可能还没建，跳过「目录存在」这一道检查。 */
interface ExternalPathWriteOptions {
  readonly skipExistsCheck?: boolean;
}

/** 包一层后的设置服务：写外部路径时能多给一项，别的用法和原来一样。 */
type ExternalPathSettingsService = Omit<SettingsService, 'set' | 'setMany'> & {
  set(
    key: string,
    value: unknown,
    source?: 'local' | 'session',
    write?: ExternalPathWriteOptions,
  ): SettingResult;
  setMany(
    values: Readonly<Record<string, unknown>>,
    write?: ExternalPathWriteOptions,
  ): SetManyResult;
};

/**
 * 给设置服务包一层：存外部路径的项写进库前编成「上次盘符 + 相对路径」两段，
 * 读出来时按这台电脑解析回绝对路径。界面、插件、管家看到的永远是这台电脑上的绝对路径，
 * 移动硬盘换了盘符不用改任何地方；哪条都找不到时不报错，视图里带上 missing 状态。
 * 快照、恢复走库里的原值，不经这一层。
 */
export function withExternalPaths(
  service: SettingsService,
  options: ExternalPathOptions,
): ExternalPathSettingsService {
  const keys = new Set(options.keys ?? EXTERNAL_PATH_SETTING_KEYS);
  const context = { programRoot: options.programRoot, exists: options.exists };

  function resolve(value: unknown): ResolvedExternalPath | null {
    return typeof value === 'string' ? resolveExternalPath(value, context) : null;
  }

  function encode(key: string, value: unknown): unknown {
    return keys.has(key) && typeof value === 'string'
      ? encodeExternalPath(value, { programRoot: options.programRoot })
      : value;
  }

  /** 外部路径项先按这台电脑解析：非空又哪条都不在就拒，空串表示清掉，照常存。 */
  function rejectMissing(key: string, value: unknown): SettingResult | null {
    const resolved = resolve(value);
    if (!keys.has(key) || resolved?.status !== 'missing') {
      return null;
    }
    return {
      applied: false,
      code: 'invalid-setting',
      message: `找不到这个路径（不存在或没有访问权限）：${resolved.path}`,
    };
  }

  function decorate(view: SettingsView): SettingsView {
    const values: Record<string, unknown> = { ...view.values };
    const externalPaths: Record<string, ResolvedExternalPath> = {};
    for (const key of keys) {
      const resolved = resolve(values[key]);
      if (resolved === null) {
        continue;
      }
      values[key] = resolved.path;
      externalPaths[key] = resolved;
    }
    return { ...view, values, externalPaths };
  }

  return {
    store: service.store,
    all: () => decorate(service.all()),
    get: (key) => {
      const value = service.get(key);
      return keys.has(key) ? (resolve(value)?.path ?? value) : value;
    },
    set: (key, value, source, write) => {
      const rejected = write?.skipExistsCheck === true ? null : rejectMissing(key, value);
      return rejected ?? service.set(key, encode(key, value), source);
    },
    setMany: (values, write) => {
      const encoded: Record<string, unknown> = {};
      const rejected: SettingResult[] = [];
      for (const [key, value] of Object.entries(values)) {
        const blocked = write?.skipExistsCheck === true ? null : rejectMissing(key, value);
        if (blocked === null) {
          encoded[key] = encode(key, value);
        } else {
          rejected.push(blocked);
        }
      }
      if (Object.keys(encoded).length === 0) {
        return { applied: [], rejected };
      }
      const result = service.setMany(encoded);
      return { applied: result.applied, rejected: [...rejected, ...result.rejected] };
    },
    clearSession: () => {
      service.clearSession();
    },
    snapshotBestValid: () => service.snapshotBestValid(),
    restoreFromSnapshot: (payload) => service.restoreFromSnapshot(payload),
    reset: (key) => service.reset(key),
    resetGroup: (group) => service.resetGroup(group),
    resetAll: () => {
      service.resetAll();
    },
    startupReport: () => service.startupReport(),
  };
}
