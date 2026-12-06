import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
interface ScopeModule {
  HOST_FILES: Map<string, string>;
  PENDING: Map<string, string>;
  HOST_UI_DIRS: Map<string, string>;
  PENDING_UI: Map<string, string>;
  PLUGIN_TARGETS: Map<string, string>;
  PENDING_PLUGINS: Map<string, string>;
  shellScopeProblems: (names: readonly string[]) => string[];
  uiScopeProblems: (dirs: readonly string[]) => string[];
  pluginTargetProblems: (exists?: (dir: string) => boolean) => string[];
}

const {
  HOST_FILES,
  HOST_UI_DIRS,
  PENDING,
  PENDING_PLUGINS,
  PENDING_UI,
  PLUGIN_TARGETS,
  pluginTargetProblems,
  shellScopeProblems,
  uiScopeProblems,
} = (await import('../../scripts/check-shell-scope.mjs')) as unknown as ScopeModule;

const shellSrc = fileURLToPath(new URL('../../apps/shell/src', import.meta.url));
const uiComponents = fileURLToPath(new URL('../../apps/ui/src/components', import.meta.url));
const root = fileURLToPath(new URL('../../', import.meta.url));

const uiDirs = () =>
  readdirSync(uiComponents, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);

describe('本体范围检查', () => {
  it('本体里新加一个没登记的功能文件就报错，测试和声明文件不算', () => {
    expect(shellScopeProblems(['tray.ts', 'tray.test.ts', 'x.d.ts'])).toEqual([]);
    const problems = shellScopeProblems(['translate-window.ts']);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('AGENTS.md 第 13 行');
    expect(problems[0]).toContain('plugins/<插件>/server');
  });

  it('现在的本体都登记过；同一个文件不会既算底座又算待搬', () => {
    expect(shellScopeProblems(readdirSync(shellSrc))).toEqual([]);
    for (const name of PENDING.keys()) expect(HOST_FILES.has(name)).toBe(false);
  });

  it('登记了的文件都还在：搬走了要把那一行删掉', () => {
    const present = new Set(readdirSync(shellSrc).map((name) => name.replace(/\.ts$/u, '')));
    for (const name of [...HOST_FILES.keys(), ...PENDING.keys()])
      expect(present.has(name)).toBe(true);
  });
});

describe('本体界面范围检查', () => {
  it('界面里新加一个没登记的目录就报错，并说清门槛在哪、该放哪', () => {
    expect(uiScopeProblems(['status', 'preview'])).toEqual([]);
    const problems = uiScopeProblems(['translate-panel']);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('apps/ui/src/components/translate-panel/');
    expect(problems[0]).toContain('AGENTS.md 第 13 行');
    expect(problems[0]).toContain('plugins/schedule/client');
    expect(problems[0]).toContain('PENDING_UI');
  });

  it('PENDING 里的界面目录不报错', () => {
    for (const dir of PENDING_UI.keys()) expect(uiScopeProblems([dir])).toEqual([]);
  });

  it('现在的界面目录都登记过；同一个目录不会既留本体又待搬', () => {
    expect(uiScopeProblems(uiDirs())).toEqual([]);
    for (const dir of PENDING_UI.keys()) expect(HOST_UI_DIRS.has(dir)).toBe(false);
  });

  it('登记了的界面目录都还在：搬走了要把那一行删掉', () => {
    const present = new Set(uiDirs());
    for (const dir of [...HOST_UI_DIRS.keys(), ...PENDING_UI.keys()])
      expect(present.has(dir)).toBe(true);
  });

  it('待搬的界面目录指向真的插件目录', () => {
    for (const dir of PENDING_UI.values()) expect(existsSync(join(root, dir))).toBe(true);
  });
});

describe('列为插件的功能对照', () => {
  it('对照里的插件目录都在，不报错', () => {
    expect(pluginTargetProblems()).toEqual([]);
    for (const feature of PENDING_PLUGINS.keys()) expect(PLUGIN_TARGETS.has(feature)).toBe(true);
  });

  it('对照里的插件目录缺了就报错，并说清门槛在哪、该放哪', () => {
    const problems = pluginTargetProblems(() => false);
    expect(problems).toHaveLength(PLUGIN_TARGETS.size);
    expect(problems[0]).toContain('AGENTS.md 第 13 行');
    expect(problems[0]).toContain('PENDING_PLUGINS');
    expect(problems[0]).toContain('（server、client）');
  });

  it('PENDING 里记下的功能，插件目录还没建也不报', () => {
    PENDING_PLUGINS.set('假功能', '说明');
    PLUGIN_TARGETS.set('假功能', 'plugins/not-built-yet');
    try {
      expect(pluginTargetProblems()).toEqual([]);
    } finally {
      PLUGIN_TARGETS.delete('假功能');
      PENDING_PLUGINS.delete('假功能');
    }
  });
});
