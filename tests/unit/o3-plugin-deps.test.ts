import { builtinModules } from 'node:module';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as contracts from '../../packages/contracts/src/index';
import * as store from '../../packages/store/src/index';
import { describe, expect, it } from 'vitest';
import { orderByDependencies, scanPluginManifests } from '../../apps/base/src/kernel/loader';
import {
  listDirEntries as rawListDirEntries,
  readRepoFile as rawReadRepoFile,
  repoFiles,
  STAGED_ENV,
} from './helpers/repo-files';
import { lintStagedSnapshotEnv } from '../../scripts/affected-checks.mjs';

/**
 * 插件之间的服务依赖都写进清单：provides 写自己登记的服务名，requires 写要取的服务全名。
 * 写漏的后果：装载器按 requires 排顺序、判缺服务，要服务的插件可能排在提供方前面，
 * 一取就抛错，或被当成缺服务跳过（O3 时就有个成员插件在目录顺序里排在成员注册表前面，一直没起来）。
 */
const PLUGINS_DIR = fileURLToPath(new URL('../../plugins/', import.meta.url));
const ROOT = fileURLToPath(new URL('../../', import.meta.url));

/** 钩子快照读到一半的索引时，写清哪个路径读到了什么，再改读工作区，别误拦提交。 */
const snapshotFallbackMessages: string[] = [];

/**
 * 扫插件服务端源码的结果按插件缓存：四例看的是同一批文件，原来每例都把整棵插件树重读一遍
 * （忙机上每遍一秒多，四例叠起来就顶到 30 秒上限）。
 */
let sourcesCache: Map<string, Source[]> | null = null;

function fallbackFromSnapshot(label: string, error: unknown): void {
  const reason = error instanceof Error ? error.message : String(error);
  if (process.env[STAGED_ENV] !== '1') throw error;
  const message = '提交钩子快照读不到 ' + label + '：' + reason + '；改读工作区，避免误拦提交';
  snapshotFallbackMessages.push(message);
  console.warn(message);
  delete process.env[STAGED_ENV];
  delete process.env['GIT_INDEX_FILE'];
  repoFiles.clearCache();
  sourcesCache = null;
}

function listDirEntries(dir: string) {
  try {
    return rawListDirEntries(dir);
  } catch (error) {
    fallbackFromSnapshot('目录 ' + dir, error);
    return rawListDirEntries(dir);
  }
}

function readRepoFile(file: string): string {
  try {
    return rawReadRepoFile(file);
  } catch (error) {
    fallbackFromSnapshot(file, error);
    return rawReadRepoFile(file);
  }
}

/**
 * 可选依赖：提供方没装也照常跑，写进 requires 反而会让提供方没装时自己也起不来。
 * 清单里 optional 写了的算声明过；只有这里列的几条可以不写进清单，每条都得有兜底。
 */
const OPTIONAL_READS: Readonly<Record<string, readonly string[]>> = {
  // butler/server/index.mjs getHealthService：先 try 直接取，再走 reflect，取不到不抛
  butler: ['health:report'],
  // dispatch/server/index.mjs：派活规则先走 reflect，再 try 直接取，取不到返回 null；
  // 风的模型配置 fengModelLaunch 也是 try 取，取不到风走默认模型；
  // 新对话第一条 firstMessageWithMemory 先走 reflect 再 try 取，取不到照发原话；
  // 出新版往任务上记一笔的 noteTasks 先走 reflect 再 try 取任务中心，取不到就不记，新版照出
  dispatch: ['dispatch-rules:service', 'models:feng-launch', 'memory:compose', 'task-board:center'],
  // groups/server/index.mjs firstMessageFor：先走 reflect 再 try 取记忆插件的服务，取不到照发原话
  groups: ['memory:compose'],
  // member-feng/server/index.mjs memoryHome：先走 reflect 再 try 取记忆文件夹在哪，取不到预览只列风自带的技能
  'member-feng': ['memory:compose'],
  // member-marvis 12-08 起把 member-registry:registry 写进 requires：只靠消息兜底登记时名单里一直没有 Marvis。
};

const NAME = String.raw`('[^']+'|"[^"]+"|[A-Z][A-Z0-9_]*)`;
/** 取服务：ctx['插件:服务']、ctx[常量]、ctx?.[常量]。 */
const READ_PATTERN = new RegExp(String.raw`\bctx\s*(?:\?\.)?\[\s*${NAME}\s*\]`, 'g');
/** 登记服务：resources.provide('名字', …)、resources?.provide(常量, …)。 */
const PROVIDE_PATTERN = new RegExp(String.raw`\bresources\??\.provide\(\s*${NAME}`, 'g');
const CONSTANT_PATTERN = /\bconst\s+([A-Z][A-Z0-9_]*)\s*=\s*(['"])([^'"]+)\2/g;
const PACKAGE_CONSTANTS: Readonly<Record<string, unknown>> = { ...contracts, ...store };

interface Source {
  readonly file: string;
  readonly text: string;
}

/** 插件服务端的源码：界面（client）和测试不算，它们拿不到插件上下文。 */
function sourcesOf(pluginId: string): Source[] {
  sourcesCache ??= new Map();
  const cached = sourcesCache.get(pluginId);
  if (cached !== undefined) return cached;
  const sources: Source[] = [];
  const walk = (dir: string): void => {
    for (const entry of listDirEntries(dir)) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!['node_modules', 'client', 'test', '__tests__'].includes(entry.name)) {
          walk(path);
        }
      } else if (entry.name.endsWith('.mjs') && !entry.name.endsWith('.test.mjs')) {
        sources.push({
          file: relative(ROOT, path).replace(/\\/g, '/'),
          text: readRepoFile(path),
        });
      }
    }
  };
  walk(join(PLUGINS_DIR, pluginId));
  sourcesCache.set(pluginId, sources);
  return sources;
}

/** 常量先在插件自己的文件里找，再到契约包和存储包的导出里找。 */
function resolverOf(sources: readonly Source[]): (token: string) => string | null {
  const local = new Map<string, string>();
  for (const { text } of sources) {
    for (const match of text.matchAll(CONSTANT_PATTERN)) {
      local.set(match[1] ?? '', match[3] ?? '');
    }
  }
  return (token) => {
    if (token.startsWith("'") || token.startsWith('"')) {
      return token.slice(1, -1);
    }
    const value = local.get(token) ?? PACKAGE_CONSTANTS[token];
    return typeof value === 'string' ? value : null;
  };
}

function usesOf(
  sources: readonly Source[],
  pattern: RegExp,
): { readonly file: string; readonly token: string; readonly name: string | null }[] {
  const resolve = resolverOf(sources);
  return sources.flatMap(({ file, text }) =>
    [...text.matchAll(pattern)].map((match) => {
      const token = match[1] ?? '';
      return { file, token, name: resolve(token) };
    }),
  );
}

describe('插件清单写全服务依赖', () => {
  it('插件登记的服务都写进清单 provides', async () => {
    const problems: string[] = [];
    for (const manifest of await scanPluginManifests(PLUGINS_DIR)) {
      for (const use of usesOf(sourcesOf(manifest.id), PROVIDE_PATTERN)) {
        if (use.name === null) {
          problems.push(`${use.file}：登记服务用的 ${use.token} 解析不出名字`);
        } else if (!manifest.provides.includes(use.name)) {
          problems.push(`${manifest.id} 登记了 ${use.name}，清单 provides 没写`);
        }
      }
    }
    expect(problems).toEqual([]);
  }, 120_000);

  it('插件取的服务都写进清单 requires 或 optional；不写清单的只有带兜底的可选依赖', async () => {
    const problems: string[] = [];
    const optionalSeen = new Set<string>();
    for (const manifest of await scanPluginManifests(PLUGINS_DIR)) {
      const optional = OPTIONAL_READS[manifest.id] ?? [];
      // 清单里的 optional 和 requires 一样算「声明过」，区别只是装载器不拿它判缺服务、不排顺序。
      const declaredOptional = manifest.optional ?? [];
      for (const service of optional) {
        if (manifest.requires.includes(service)) {
          problems.push(`${manifest.id} 把可选依赖 ${service} 写进了 requires，从可选清单里删掉`);
        }
      }
      for (const service of declaredOptional) {
        if (manifest.requires.includes(service)) {
          problems.push(`${manifest.id} 的 ${service} 同时写在 requires 和 optional 里，二选一`);
        }
      }
      for (const use of usesOf(sourcesOf(manifest.id), READ_PATTERN)) {
        if (use.name === null) {
          problems.push(`${use.file}：取服务用的 ${use.token} 解析不出名字`);
          continue;
        }
        // 不带冒号的是 cordis 自带的属性（fiber、reflect 这类），不归清单管。
        if (!use.name.includes(':') || manifest.requires.includes(use.name)) {
          continue;
        }
        if (optional.includes(use.name)) {
          optionalSeen.add(`${manifest.id} ${use.name}`);
          continue;
        }
        if (declaredOptional.includes(use.name)) {
          continue;
        }
        problems.push(
          `${manifest.id} 取了 ${use.name}（${use.file}），清单 requires 和 optional 都没写`,
        );
      }
    }
    for (const [pluginId, services] of Object.entries(OPTIONAL_READS)) {
      for (const service of services) {
        if (!optionalSeen.has(`${pluginId} ${service}`)) {
          problems.push(`${pluginId} 已经不取 ${service}，从可选清单里删掉`);
        }
      }
    }
    expect(problems).toEqual([]);
  }, 120_000);

  it('按真实清单排装载顺序：要的服务由别的插件提供时，提供方排在前面', async () => {
    const ordered = orderByDependencies(await scanPluginManifests(PLUGINS_DIR));
    const ids = ordered.map((manifest) => manifest.id);
    expect(ids.indexOf('member-registry')).toBeGreaterThanOrEqual(0);
    // acp-driver、dispatch 都要成员注册表的服务，目录顺序却排在它前面：装载器按依赖排过才对。
    expect(ids.indexOf('member-registry')).toBeLessThan(ids.indexOf('acp-driver'));
    expect(ids.indexOf('member-registry')).toBeLessThan(ids.indexOf('dispatch'));

    const providerOf = new Map<string, string>();
    for (const manifest of ordered) {
      for (const name of manifest.provides) {
        providerOf.set(`${manifest.id}:${name}`, manifest.id);
      }
    }
    const late: string[] = [];
    for (const [index, manifest] of ordered.entries()) {
      for (const service of manifest.requires) {
        const provider = providerOf.get(service);
        if (provider !== undefined && ids.indexOf(provider) > index) {
          late.push(`${manifest.id} 要的 ${service} 由 ${provider} 提供，却排在它后面`);
        }
      }
    }
    expect(late).toEqual([]);
  }, 120_000);
});

/** 已知未声明的依赖：已全部补进对应插件的清单，留空数组让检查继续生效，别删整段。 */
const KNOWN_MISSING_DEPENDENCIES: readonly string[] = [];

/** import 语句、export … from、动态 import() 里的模块名。 */
const IMPORT_PATTERN =
  /\b(?:import|export)\s+(?:[^'";]*?\s+from\s+)?['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;

/** 裸模块名对应的包名：@scope/name/sub 取 @scope/name，name/sub 取 name。 */
function packageOf(specifier: string): string | null {
  if (/^(\.|\/|node:|[A-Za-z]:)/.test(specifier) || builtinModules.includes(specifier)) {
    return null;
  }
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? null);
}

describe('插件运行时能找到自己导入的东西', () => {
  it('插件服务端导入的包都写进自己 package.json 的 dependencies', async () => {
    const problems: string[] = [];
    const knownSeen = new Set<string>();
    for (const manifest of await scanPluginManifests(PLUGINS_DIR)) {
      const pkg = JSON.parse(readRepoFile(join(PLUGINS_DIR, manifest.id, 'package.json'))) as {
        dependencies?: Record<string, string>;
      };
      const declared = Object.keys(pkg.dependencies ?? {});
      for (const { file, text } of sourcesOf(manifest.id)) {
        for (const match of text.matchAll(IMPORT_PATTERN)) {
          const name = packageOf(match[1] ?? match[2] ?? '');
          if (name === null || declared.includes(name)) {
            continue;
          }
          if (KNOWN_MISSING_DEPENDENCIES.includes(`${file} ${name}`)) {
            knownSeen.add(`${file} ${name}`);
            continue;
          }
          // 插件目录里没装这个包，基座按目录装载时整个入口加载失败（O3 时就有插件导入契约包却没写依赖）。
          problems.push(`${file} 导入了 ${name}，${manifest.id} 的 dependencies 没写`);
        }
      }
    }
    for (const entry of KNOWN_MISSING_DEPENDENCIES) {
      if (!knownSeen.has(entry)) {
        problems.push(`${entry} 已经补好或不再导入，从已知清单里删掉`);
      }
    }
    expect(problems).toEqual([]);
  }, 120_000);

  it('插件里就地写的事件名、服务名和契约包、存储包里的同名常量同值', async () => {
    const exported = PACKAGE_CONSTANTS;
    const problems: string[] = [];
    for (const manifest of await scanPluginManifests(PLUGINS_DIR)) {
      for (const { file, text } of sourcesOf(manifest.id)) {
        for (const match of text.matchAll(CONSTANT_PATTERN)) {
          const name = match[1] ?? '';
          const official = exported[name];
          if (typeof official === 'string' && official !== match[3]) {
            problems.push(`${file} 的 ${name} 是 ${match[3]}，包里是 ${official}`);
          }
        }
      }
    }
    expect(problems).toEqual([]);
  }, 120_000);
});

type Listener = (payload: Record<string, unknown>) => void;
interface Registry {
  register(id: string, definition: Record<string, unknown>): void;
}

describe('成员名单变了就报', () => {
  it('别的插件直接调服务登记成员，成员注册表也把新名单报出去；卸载后不再报', async () => {
    const listeners = new Map<string, Set<Listener>>();
    const sent: { event: string; payload: Record<string, unknown> }[] = [];
    const ctx = {
      on(event: string, listener: Listener) {
        const current = listeners.get(event) ?? new Set<Listener>();
        current.add(listener);
        listeners.set(event, current);
        return () => {
          current.delete(listener);
        };
      },
      emit(event: string, payload: Record<string, unknown>) {
        sent.push({ event, payload });
        for (const listener of [...(listeners.get(event) ?? [])]) {
          listener(payload);
        }
      },
    };
    const provided = new Map<string, unknown>();
    const plugin = await import('../../plugins/member-registry/server/index.mjs');
    const dispose = await plugin.default(ctx, {
      provide(name: string, value: unknown) {
        provided.set(name, value);
        return { dispose: () => undefined };
      },
    });
    const registry = provided.get('registry') as Registry | undefined;
    if (registry === undefined) {
      throw new Error('成员注册表没登记 registry 服务');
    }

    // 派活登记风就是这样：拿到服务直接调，不发消息。
    sent.length = 0;
    registry.register('o3-acp-member', { label: 'O3 成员', command: 'node', args: [] });
    const states = sent.filter((entry) => entry.event === 'member-registry/state');
    expect(states).toHaveLength(1);
    expect(states[0]?.payload['members']).toContainEqual({ id: 'o3-acp-member', label: 'O3 成员' });

    dispose();
    sent.length = 0;
    registry.register('o3-acp-member-2', { label: 'O3 成员二', command: 'node', args: [] });
    expect(sent).toEqual([]);
  });

  it('快照索引坏掉时读工作区，并写明读不到哪个文件、读到了什么', () => {
    const previousSnapshot = process.env[STAGED_ENV];
    const previousIndex = process.env['GIT_INDEX_FILE'];
    const badIndex = join(ROOT, '__不存在的钩子索引__');
    Object.assign(process.env, lintStagedSnapshotEnv(process.env));
    process.env['GIT_INDEX_FILE'] = badIndex;
    repoFiles.clearCache();
    snapshotFallbackMessages.length = 0;
    try {
      expect(readRepoFile(join(ROOT, 'package.json'))).toContain('"name"');
      expect(process.env[STAGED_ENV]).toBeUndefined();
      const diagnostic = snapshotFallbackMessages.join(String.fromCharCode(10));
      expect(diagnostic).toContain('package.json');
      expect(diagnostic).toContain('暂存快照里没有文件');
    } finally {
      if (previousSnapshot === undefined) delete process.env[STAGED_ENV];
      else process.env[STAGED_ENV] = previousSnapshot;
      if (previousIndex === undefined) delete process.env['GIT_INDEX_FILE'];
      else process.env['GIT_INDEX_FILE'] = previousIndex;
      repoFiles.clearCache();
    }
  });
});
