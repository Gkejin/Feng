import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities';

/**
 * G9 走查 52、101：项目插件自动发现电脑上的仓库，记下目录、远程地址、猜的分类。
 * 全用临时目录搭一台「电脑」：家目录、风的便携文件夹、旁边放着的项目，真实的作用域文件能力只读去看。
 */

type Listener = (payload: unknown) => void;

interface Discovered {
  path: string;
  name: string;
  remoteUrl: string | null;
  suggestedVisibility: string;
  visibilityReason: string;
  visibilityReasonText: string;
  hasLicense: boolean;
  registeredId: string | null;
}

interface Registry {
  list(): Promise<Record<string, unknown>[]>;
  rulesForPath(path: string): Promise<Record<string, unknown> | null>;
  discover(extra?: string[]): Promise<{
    ok: boolean;
    discovered?: Discovered[];
    scanned?: number;
    truncated?: boolean;
    error?: string;
  }>;
}

const serverUrl = new URL('../../plugins/projects/server/index.mjs', import.meta.url).href;
const { default: apply } = (await import(serverUrl)) as {
  default: (ctx: unknown, resources: Record<string, unknown>) => () => void;
};
const discoverUrl = new URL('../../plugins/projects/server/discover.mjs', import.meta.url).href;
const { sanitizeRemoteUrl, remoteUrlFromConfig, guessVisibility } = (await import(discoverUrl)) as {
  sanitizeRemoteUrl: (raw: unknown) => string | null;
  remoteUrlFromConfig: (text: unknown) => string | null;
  guessVisibility: (input: { remoteUrl: string | null; hasLicense: boolean }) => {
    visibility: string;
    reason: string;
  };
};

const temps: string[] = [];
afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

function write(root: string, relative: string, text: string): void {
  const target = join(root, ...relative.split('/'));
  mkdirSync(join(target, '..'), { recursive: true });
  writeFileSync(target, text);
}

// 令牌拼出来，不在源码里留一整段像令牌的字。
const FAKE_TOKEN = `${['gh', 'p_'].join('')}${'Q1w2E3r4'.repeat(5)}`;

function gitConfig(remotes: Record<string, string>): string {
  const lines = ['[core]', '\trepositoryformatversion = 0'];
  for (const [name, url] of Object.entries(remotes)) {
    lines.push(
      `[remote "${name}"]`,
      `\turl = ${url}`,
      `\tfetch = +refs/heads/*:refs/remotes/${name}/*`,
    );
  }
  return `${lines.join('\n')}\n`;
}

/** 一个普通仓库：.git 是文件夹，里面有 config。 */
function repo(root: string, remotes: Record<string, string> = {}): void {
  write(root, '.git/HEAD', 'ref: refs/heads/main\n');
  write(root, '.git/config', gitConfig(remotes));
}

/** 搭一台电脑：parent 下有家目录、风的便携文件夹（里面是「数据」）和几处项目。 */
function machine() {
  const parent = mkdtempSync(join(tmpdir(), 'feng-projects-discover-'));
  temps.push(parent);
  const home = join(parent, 'home');
  const portable = join(parent, 'feng-portable');
  const fengData = join(portable, '数据');
  const dataDir = join(fengData, '设置', '插件数据', 'projects');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(join(fengData, '我的', '项目', 'open-lib'), { recursive: true });
  // 家目录下：开源的（带许可证、远程地址里还夹着令牌）、私人的（有远程没许可证）、只在本机的。
  const openLib = join(home, 'code', 'open-lib');
  repo(openLib, { origin: `https://someone:${FAKE_TOKEN}@example.com/someone/open-lib.git` });
  write(openLib, 'LICENSE', 'MIT License\n');
  write(openLib, 'README.md', '# open-lib\n');
  const privateTool = join(home, 'source', 'repos', 'private-tool');
  repo(privateTool, { upstream: 'git@example.com:someone/private-tool.git' });
  const localOnly = join(home, 'Desktop', 'local-notes');
  repo(localOnly);
  // 不该收的：依赖目录里的仓库、隐藏目录里的仓库、仓库里面嵌着的仓库、别人仓库的工作副本。
  repo(join(home, 'code', 'node_modules', 'some-dep'), { origin: 'https://example.com/dep.git' });
  repo(join(home, '.cache', 'hidden-repo'));
  repo(join(openLib, 'packages', 'nested'), { origin: 'https://example.com/nested.git' });
  write(
    join(home, 'code', 'open-lib-copy'),
    '.git',
    `gitdir: ${join(openLib, '.git', 'worktrees', 'copy')}\n`,
  );
  // 风的文件夹旁边放着的项目，和风自己数据文件夹里的一个仓库（不收）。
  const sibling = join(parent, 'side-project');
  repo(sibling, { origin: 'https://example.com/someone/side-project.git' });
  repo(join(fengData, '设置', '插件数据', 'worktrees', '工作副本', 'pa-1'));
  // 风数据文件夹本身就是用户数据仓库：在数据文件夹里，不算项目。
  repo(fengData, { origin: 'https://example.com/someone/feng-data.git' });
  return { parent, home, portable, fengData, dataDir, openLib, privateTool, localOnly, sibling };
}

function boot(box: ReturnType<typeof machine>, extra: Record<string, unknown> = {}) {
  const pluginDir = mkdtempSync(join(tmpdir(), 'feng-projects-plugin-'));
  temps.push(pluginDir);
  const capabilities = createPluginCapabilities('projects', { pluginDir, dataDir: box.dataDir });
  const listeners = new Map<string, Set<Listener>>();
  let registry: Registry | null = null;
  const ctx = {
    on(type: string, listener: Listener) {
      const set = listeners.get(type) ?? new Set<Listener>();
      set.add(listener);
      listeners.set(type, set);
      return () => set.delete(listener);
    },
    emit(type: string, payload: Record<string, unknown>) {
      for (const listener of listeners.get(type) ?? []) listener(payload);
    },
    effect(fn: () => (() => void) | void) {
      fn();
    },
    fs: (scope?: { allow?: string[]; readonlyAllow?: string[] }) => capabilities.fs(scope),
  };
  const dispose = apply(ctx, {
    dataDir: box.dataDir,
    fengDataRoot: box.fengData,
    homeDir: box.home,
    memoryProjectsRoot: join(box.fengData, '我的', '项目'),
    privateWordsFile: join(box.parent, '没有这个文件.txt'),
    askHost: () => Promise.resolve({ canceled: true }),
    ...extra,
    provide: (name: string, service: Registry) => {
      if (name === 'registry') registry = service;
      return { dispose: () => undefined };
    },
  });
  let sequence = 0;
  function command(op: string, fields: Record<string, unknown> = {}) {
    sequence += 1;
    const requestId = `d-${sequence}`;
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`等 ${op} 回执超时`)), 10_000);
      const stop = ctx.on('projects/state', (payload) => {
        const state = (payload as { state?: Record<string, unknown> }).state;
        if (state?.['requestId'] !== requestId) return;
        clearTimeout(timer);
        stop();
        resolve(state);
      });
      ctx.emit('projects/command', { ...fields, op, requestId });
    });
  }
  return {
    dispose,
    command,
    get registry(): Registry {
      if (registry === null) throw new Error('没提供 registry');
      return registry;
    },
  };
}

describe('远程地址和分类猜测（纯函数）', () => {
  it('去掉地址里的用户名、口令、令牌，SSH 写法原样留着', () => {
    expect(sanitizeRemoteUrl(`https://me:${FAKE_TOKEN}@example.com/me/x.git`)).toBe(
      'https://example.com/me/x.git',
    );
    expect(sanitizeRemoteUrl(`https://example.com/me/x.git?access_token=${FAKE_TOKEN}`)).toBe(
      'https://example.com/me/x.git',
    );
    expect(sanitizeRemoteUrl('git@example.com:me/x.git')).toBe('git@example.com:me/x.git');
    expect(sanitizeRemoteUrl('ssh://git@example.com/me/x.git')).toBe('ssh://example.com/me/x.git');
    expect(sanitizeRemoteUrl('有空格 的地址')).toBeNull();
    expect(sanitizeRemoteUrl(42)).toBeNull();
  });

  it('先认 origin，没有 origin 取第一个远程', () => {
    expect(
      remoteUrlFromConfig(
        gitConfig({ backup: 'https://example.com/b.git', origin: 'https://example.com/o.git' }),
      ),
    ).toBe('https://example.com/o.git');
    expect(remoteUrlFromConfig(gitConfig({ upstream: 'https://example.com/u.git' }))).toBe(
      'https://example.com/u.git',
    );
    expect(remoteUrlFromConfig(gitConfig({}))).toBeNull();
  });

  it('有许可证才猜开源，没远程一律私人', () => {
    expect(guessVisibility({ remoteUrl: null, hasLicense: true })).toEqual({
      visibility: 'private',
      reason: 'no-remote',
    });
    expect(guessVisibility({ remoteUrl: 'https://example.com/x.git', hasLicense: true })).toEqual({
      visibility: 'open-source',
      reason: 'license',
    });
    expect(guessVisibility({ remoteUrl: 'https://example.com/x.git', hasLicense: false })).toEqual({
      visibility: 'private',
      reason: 'no-license',
    });
  });
});

describe('自动发现电脑上的项目仓库', () => {
  it('在家目录常放代码的地方和风的文件夹旁边找到仓库，记下目录、远程、猜的分类', async () => {
    const box = machine();
    const app = boot(box);
    try {
      const result = await app.registry.discover();
      expect(result.ok).toBe(true);
      const byName = new Map((result.discovered ?? []).map((item) => [item.name, item]));
      expect([...byName.keys()].sort()).toEqual(
        ['local-notes', 'open-lib', 'private-tool', 'side-project'].sort(),
      );
      const open = byName.get('open-lib');
      expect(open?.path).toBe(box.openLib);
      expect(open?.remoteUrl).toBe('https://example.com/someone/open-lib.git');
      expect(open?.suggestedVisibility).toBe('open-source');
      expect(open?.hasLicense).toBe(true);
      expect(byName.get('private-tool')?.remoteUrl).toBe(
        'git@example.com:someone/private-tool.git',
      );
      expect(byName.get('private-tool')?.suggestedVisibility).toBe('private');
      expect(byName.get('local-notes')?.remoteUrl).toBeNull();
      expect(byName.get('local-notes')?.visibilityReasonText).toContain('没有远程仓库');
      // 令牌不出现在交回的任何一处。
      expect(JSON.stringify(result)).not.toContain(FAKE_TOKEN);
    } finally {
      app.dispose();
    }
  });

  it('登记过的标出编号；登记时记下远程地址，派活规矩里也带着', async () => {
    const box = machine();
    const app = boot(box);
    try {
      const added = await app.command('projects.add', {
        path: box.openLib,
        name: 'open-lib',
        visibility: 'open-source',
      });
      expect(added['ok']).toBe(true);
      const project = added['project'] as Record<string, unknown>;
      expect(project['remoteUrl']).toBe('https://example.com/someone/open-lib.git');
      const result = await app.registry.discover();
      const open = (result.discovered ?? []).find((item) => item.name === 'open-lib');
      expect(open?.registeredId).toBe(project['id']);
      const rules = await app.registry.rulesForPath(join(box.openLib, 'src'));
      expect(rules?.['remoteUrl']).toBe('https://example.com/someone/open-lib.git');
      // 清单文件里也不留令牌。
      const stored = readFileSync(join(box.dataDir, '项目清单.json'), 'utf8');
      expect(stored).not.toContain(FAKE_TOKEN);
      expect(stored).toContain('https://example.com/someone/open-lib.git');
    } finally {
      app.dispose();
    }
  });

  it('翻到时限就交回已经看过的、标没找完，不让界面等到没有响应', async () => {
    const box = machine();
    // 假时钟：每问一次往前走 1 秒，时限 3 秒，翻不完家目录就到点。
    let tick = 0;
    const app = boot(box, { now: () => (tick += 1_000), discoverBudgetMs: 3_000 });
    try {
      const result = await app.registry.discover();
      expect(result.ok).toBe(true);
      expect(result.truncated).toBe(true);
      expect(result.scanned ?? 0).toBeGreaterThan(0);
      expect((result.discovered ?? []).length).toBeLessThan(4);
    } finally {
      app.dispose();
    }
    // 时限够用时照常找全，不标没找完。
    const roomy = boot(box, { discoverBudgetMs: 60_000 });
    try {
      const result = await roomy.registry.discover();
      expect(result.truncated).toBe(false);
      expect((result.discovered ?? []).length).toBe(4);
    } finally {
      roomy.dispose();
    }
  });

  it('另指一个文件夹也往下找；路径不对报人话', async () => {
    const box = machine();
    const elsewhere = join(box.parent, 'far', 'away');
    repo(join(elsewhere, 'deep-project'), { origin: 'https://example.com/deep.git' });
    const app = boot(box);
    try {
      const found = await app.command('projects.discover', { path: elsewhere });
      expect(found['ok']).toBe(true);
      const names = (found['discovered'] as Discovered[]).map((item) => item.name);
      expect(names).toContain('deep-project');
      const bad = await app.command('projects.discover', { path: 'relative/path' });
      expect(bad['ok']).toBe(false);
      expect(String(bad['error'])).toContain('完整的路径');
    } finally {
      app.dispose();
    }
  });

  it('旧清单没有远程地址：读进来一条不丢，列清单时补上', async () => {
    const box = machine();
    const oldList = {
      version: 1,
      projects: [
        {
          id: 'p-abc123',
          name: 'side-project',
          rootPath: box.sibling,
          visibility: 'private',
          gateEnabled: false,
          readonlyGuard: false,
          note: '旧版登记的',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    };
    writeFileSync(join(box.dataDir, '项目清单.json'), JSON.stringify(oldList));
    const app = boot(box);
    try {
      const listed = await app.command('projects.list');
      const projects = listed['projects'] as Record<string, unknown>[];
      expect(projects).toHaveLength(1);
      expect(projects[0]?.['note']).toBe('旧版登记的');
      expect(projects[0]?.['remoteUrl']).toBe('https://example.com/someone/side-project.git');
      const stored = JSON.parse(readFileSync(join(box.dataDir, '项目清单.json'), 'utf8')) as {
        projects: Record<string, unknown>[];
      };
      expect(stored.projects[0]?.['remoteUrl']).toBe(
        'https://example.com/someone/side-project.git',
      );
      // 补远程地址不算改登记信息。
      expect(stored.projects[0]?.['updatedAt']).toBe(1);
    } finally {
      app.dispose();
    }
  });

  it('界面改项目时带来的远程地址不收', async () => {
    const box = machine();
    const app = boot(box);
    try {
      const added = await app.command('projects.add', {
        path: box.localOnly,
        name: 'local-notes',
        visibility: 'private',
      });
      const id = (added['project'] as Record<string, unknown>)['id'];
      const updated = await app.command('projects.update', {
        id,
        patch: { remoteUrl: 'https://example.com/evil.git', note: '改个说明' },
      });
      expect(updated['ok']).toBe(true);
      expect((updated['project'] as Record<string, unknown>)['remoteUrl']).toBeNull();
    } finally {
      app.dispose();
    }
  });
});
