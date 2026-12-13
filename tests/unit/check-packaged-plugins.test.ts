import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  RUNTIME_RESOURCES,
  findMissingBundleResources,
  findMissingPluginFiles,
  importSpecifiers,
  resolveRelativeImport,
} from '../../scripts/check-packaged-plugins.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

/** 这几份里 Git 跟踪着的；不在 Git 仓库里（比如解压出来的源码包）给 null。 */
function trackedOf(paths: readonly string[]): string[] | null {
  try {
    return execFileSync('git', ['-c', 'core.quotepath=false', 'ls-files', '-z', '--', ...paths], {
      cwd: repoRoot,
      encoding: 'utf8',
    })
      .split('\0')
      .filter(Boolean);
  } catch {
    return null;
  }
}
const trackedResources = trackedOf(RUNTIME_RESOURCES);

/** 风自带的技能：外壳每次打开把整个文件夹换进风的家。 */
const BUILTIN_SKILL_DIR = 'apps/风/技能/改风';
const builtinSkillFiles = readdirSync(join(repoRoot, BUILTIN_SKILL_DIR), {
  recursive: true,
  withFileTypes: true,
})
  .filter((entry) => entry.isFile())
  .map((entry) => relative(repoRoot, join(entry.parentPath, entry.name)).split(sep).join('/'));

const bundledCleanupScript = 'plugins/session-cleanup/scripts/清理辅助蜂群会话.cjs';
// 随包资源照脚本里那份清单拼：清单加了一项，这里不用跟着再写一遍。
const runtimeResources = [...RUNTIME_RESOURCES];

const sources: Record<string, string> = {
  'plugins/task-board/package.json': '{}',
  'plugins/task-board/server/index.mjs': "import '../state.mjs';",
  'plugins/task-board/state.mjs':
    "import { formatUsageCost } from '../../packages/usage/src/index.mjs';",
  'plugins/task-board/client/index.mjs': 'export function mount() {}',
  'plugins/task-board/client/ui/index.ts': "import './TaskBoard';",
  'plugins/task-board/client/ui/TaskBoard.tsx': '',
  'packages/usage/src/index.mjs': 'export function formatUsageCost() {}',
  ...Object.fromEntries(runtimeResources.map((file) => [file, '// 随包资源'])),
};
const entries = [
  'plugins/task-board/package.json',
  'plugins/task-board/server/index.mjs',
  'plugins/task-board/client/index.mjs',
  'plugins/task-board/client/ui/index.ts',
];
const packaged = Object.keys(sources).filter((file) => !file.startsWith('packages/usage/'));

describe('出包插件完整性检查', () => {
  it('只认相对导入，并把缺的相对依赖报出来', () => {
    expect(importSpecifiers("import './a.mjs'; from '@feng/contracts'")).toEqual(['./a.mjs']);
    expect(
      resolveRelativeImport('plugins/x/state.mjs', '../../packages/usage/src/index.mjs', sources),
    ).toBe('packages/usage/src/index.mjs');
    expect(findMissingPluginFiles(entries, sources, packaged)).toEqual([
      'packages/usage/src/index.mjs',
    ]);
  });

  it('依赖补齐后通过', () => {
    expect(findMissingPluginFiles(entries, sources, Object.keys(sources))).toEqual([]);
  });

  it('相对导入解析不到源码时直接报缺失，不静默跳过', () => {
    const brokenSources = {
      ...sources,
      'plugins/task-board/server/index.mjs': "import './not-here.mjs';",
    };
    expect(findMissingPluginFiles(entries, brokenSources, Object.keys(brokenSources))).toEqual([
      'plugins/task-board/server/index.mjs → ./not-here.mjs（相对导入没找到源码）',
    ]);
  });

  it('入口源码不存在时明确报源码缺失', () => {
    const entry = 'plugins/task-board/server/index.mjs';
    const withoutEntry = Object.fromEntries(
      Object.entries(sources).filter(([file]) => file !== entry),
    );
    expect(
      findMissingPluginFiles(entries, withoutEntry, [...Object.keys(withoutEntry), entry]),
    ).toEqual([entry + '（源码里也没有）']);
  });

  it('真正的空源码文件仍算存在', () => {
    const withEmptySource = {
      ...sources,
      'plugins/task-board/client/index.mjs': '',
    };
    expect(findMissingPluginFiles(entries, withEmptySource, Object.keys(withEmptySource))).toEqual(
      [],
    );
  });

  it('随包脚本、MCP 服务和 new URL 引用的 CLI 少一个都报缺失', () => {
    const packagedWithoutResources = Object.keys(sources).filter(
      (file) => !runtimeResources.includes(file),
    );
    expect(findMissingPluginFiles(entries, sources, packagedWithoutResources)).toEqual(
      [...runtimeResources].sort(),
    );
  });

  it('随包资源源码不存在时也明确报源码缺失', () => {
    const withoutScript = Object.fromEntries(
      Object.entries(sources).filter(([file]) => file !== bundledCleanupScript),
    );
    expect(
      findMissingPluginFiles(entries, withoutScript, [
        ...Object.keys(withoutScript),
        bundledCleanupScript,
      ]),
    ).toEqual([bundledCleanupScript + '（源码里也没有）']);
  });

  // 2026-11-30：「改风」技能放进了 .gitignore 忽略的文件夹，本机测试和打包都过，仓库里却没有，别人拉源码打不出同样的包。
  it.skipIf(trackedResources === null)(
    '随包资源都进了 Git：从 GitHub 拉下来的源码也打得出同样的包',
    () => {
      const tracked = trackedResources ?? [];
      expect(RUNTIME_RESOURCES.filter((file) => !tracked.includes(file))).toEqual([]);
    },
  );

  // 2026-12-05：member-feng 的 agent 脚本被内联进 dispatch 单文件，按源码追依赖全过，打包后那条路径却落空。
  it('产物单文件里按 import.meta.url 算出的路径落空就报错', () => {
    const bundleSources = {
      'build/bundle/plugins/dispatch/server/index.mjs':
        "var ACP_AGENT_ENTRY = fileURLToPath(new URL('./agent/acp-agent.mjs', import.meta.url));",
    };
    expect(
      findMissingBundleResources(bundleSources, [
        'build/bundle/plugins/dispatch/server/index.mjs',
        'plugins/member-feng/agent/acp-agent.mjs',
      ]),
    ).toEqual([
      'build/bundle/plugins/dispatch/server/index.mjs → ./agent/acp-agent.mjs' +
        '（产物里没有 build/bundle/plugins/dispatch/server/agent/acp-agent.mjs）',
    ]);
  });

  it('产物单文件里算出的路径在产物里存在就放行', () => {
    const bundleSources = {
      'build/bundle/plugins/gemini-bridge/server/index.mjs':
        "const RUNNER = fileURLToPath(new URL('./assets/runner.mjs', import.meta.url));",
    };
    expect(
      findMissingBundleResources(bundleSources, [
        'build/bundle/plugins/gemini-bridge/server/index.mjs',
        'build/bundle/plugins/gemini-bridge/server/assets/runner.mjs',
      ]),
    ).toEqual([]);
  });

  // fake-agent 只在开发和端到端测试里当假成员用：打包版不带它，按 import.meta.url 定位落空也放行。
  it('fake-agent 白名单放行，产物里没有也不报落空', () => {
    const bundleSources = {
      'build/bundle/plugins/acp-driver/server/index.mjs':
        "var FAKE = fileURLToPath(new URL('../../tools/fake-agent/index.mjs', import.meta.url));",
      'build/bundle/plugins/member-registry/server/index.mjs':
        "var FAKE = fileURLToPath(new URL('../../tools/fake-agent/index.mjs', import.meta.url));",
    };
    expect(
      findMissingBundleResources(bundleSources, [
        'build/bundle/plugins/acp-driver/server/index.mjs',
        'build/bundle/plugins/member-registry/server/index.mjs',
      ]),
    ).toEqual([]);
  });

  it('产物里的转义写法还原成真路径再比对', () => {
    const bundleSources = {
      'build/bundle/plugins/member-feng/server/index.mjs':
        'const FENG_CLI = fileURLToPath(new URL("../../../apps/\\u98CE/src/cli.ts", import.meta.url));',
    };
    expect(
      findMissingBundleResources(bundleSources, [
        'build/bundle/plugins/member-feng/server/index.mjs',
      ]),
    ).toEqual([
      'build/bundle/plugins/member-feng/server/index.mjs → ../../../apps/风/src/cli.ts' +
        '（产物里没有 build/bundle/apps/风/src/cli.ts）',
    ]);
  });

  // 真实打包片段：esbuild 把 if (existsSync(built)) return built; 压在一行，且前面有环境变量门控。
  it('打包后多行改单行的环境变量门控回落放行', () => {
    const bundleSources = {
      'build/bundle/plugins/member-feng/server/index.mjs':
        'function resolveFengCli(env = process.env) {\n' +
        '  const bundleRoot = env["FENG_BUNDLE_ROOT"];\n' +
        '  if (bundleRoot !== "") { const built = join(bundleRoot, "apps", "\\u98CE", "cli.mjs"); if (existsSync(built)) return built; }\n' +
        '  return fileURLToPath(new URL("../../../apps/\\u98CE/src/cli.ts", import.meta.url));\n' +
        '}',
    };
    expect(
      findMissingBundleResources(bundleSources, [
        'build/bundle/plugins/member-feng/server/index.mjs',
      ]),
    ).toEqual([]);
  });

  it('先看 FENG_PLUGINS_ROOT 再回落的写法放行', () => {
    const bundleSources = {
      'build/bundle/plugins/member-feng/server/index.mjs':
        'const FENG_CLI = process.env.FENG_PLUGINS_ROOT' +
        " ?? fileURLToPath(new URL('../../../apps/风/src/cli.ts', import.meta.url));",
    };
    expect(
      findMissingBundleResources(bundleSources, [
        'build/bundle/plugins/member-feng/server/index.mjs',
      ]),
    ).toEqual([]);
  });

  it('风自带的技能每份都登记成随包资源；打包只带它，不带开发时链到自己记忆仓库的技能', () => {
    expect(builtinSkillFiles.filter((file) => !RUNTIME_RESOURCES.includes(file))).toEqual([]);
    const manifest = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as {
      build: { files: string[] };
    };
    expect(manifest.build.files.filter((glob) => glob.startsWith('apps/风/技能'))).toEqual([
      `${BUILTIN_SKILL_DIR}/**/*`,
    ]);
  });
});

describe('出包开发期日志检查', () => {
  it('归档里或产品目录里出现 debug.log 就报错', () => {
    expect(
      findMissingPluginFiles(entries, sources, [
        ...Object.keys(sources),
        'debug.log',
        'programs/debug.log',
      ]),
    ).toEqual(['产物里不该带开发期日志：debug.log', '产物里不该带开发期日志：programs/debug.log']);
  });

  it('名字里带 debug.log 但不是这份日志的不报', () => {
    expect(
      findMissingPluginFiles(entries, sources, [
        ...Object.keys(sources),
        'debug.log.bak',
        'plugins/x/debug.log.txt',
        'plugins/x/notes.log',
      ]),
    ).toEqual([]);
  });

  // 2026-12-06：debug.log 是开发期文件，Electron 把自己的 dist 整份复制进产品目录，build.files 的排除管不到，靠打包清单和检查双保险。
  it('package.json 打包文件表里排除了 debug.log', () => {
    const manifest = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as {
      build: { files: string[] };
    };
    expect(manifest.build.files).toContain('!**/debug.log');
  });
});
