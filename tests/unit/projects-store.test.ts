import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities';

interface Project {
  id: string;
  name: string;
  rootPath: string;
  visibility: 'open-source' | 'private';
  memoryProject: string | null;
  groupId: string | null;
  gateEnabled: boolean;
  readonlyGuard: boolean;
  note: string | null;
  lastGate: { at: number; ok: boolean; total: number; scanned: number; truncated: boolean } | null;
  createdAt: number;
  updatedAt: number;
}

type Result = { ok: true; project: Project } | { ok: false; error: string; code?: string };

interface Store {
  file: string;
  list(): Promise<Project[]>;
  get(id: string): Promise<Project | null>;
  add(input: Record<string, unknown>): Promise<Result>;
  update(id: string, patch: Record<string, unknown>): Promise<Result>;
  remove(id: string): Promise<{ ok: boolean; error?: string }>;
  setLastGate(id: string, summary: unknown): Promise<Result>;
}

const storeUrl = new URL('../../plugins/projects/server/store.mjs', import.meta.url).href;
const { createProjectStore, validateFields, reviveProject } = (await import(storeUrl)) as {
  createProjectStore: (options: {
    fs: unknown;
    dataDir: string;
    now?: () => number;
    random?: () => number;
    log?: (level: string, message: string) => void;
  }) => Store;
  validateFields: (
    input: unknown,
    options?: { partial?: boolean },
  ) => { ok: boolean; error?: string; fields?: Record<string, unknown> };
  reviveProject: (value: unknown) => Project | null;
};
const pathsUrl = new URL('../../plugins/projects/server/paths.mjs', import.meta.url).href;
const paths = (await import(pathsUrl)) as {
  normalizeRoot: (value: unknown) => string | null;
  pathKey: (value: string, platform?: string) => string;
  isInsideRoot: (root: string, target: string, platform?: string) => boolean;
  relativeInRoot: (root: string, target: string, platform?: string) => string | null;
  fengDataRootOf: (dataDir: string) => string | null;
  memoryProjectNameOf: (value: unknown) => { ok: boolean; value?: string | null };
};

const temps: string[] = [];
function tempDir(label: string): string {
  const dir = mkdtempSync(join(tmpdir(), `feng-projects-${label}-`));
  temps.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

function makeStore(now = (): number => 1000): { store: Store; dataDir: string; logs: string[] } {
  const dataDir = tempDir('store');
  const pluginDir = tempDir('plugin');
  const fs = createPluginCapabilities('projects', { pluginDir, dataDir }).fs();
  const logs: string[] = [];
  let seed = 0;
  const random = (): number => {
    seed += 1;
    return (seed * 0.137) % 1;
  };
  return {
    store: createProjectStore({
      fs,
      dataDir,
      now,
      random,
      log: (_level, message) => logs.push(message),
    }),
    dataDir,
    logs,
  };
}

describe('projects 路径工具', () => {
  it('normalizeRoot 只收完整路径，去掉结尾分隔符', () => {
    expect(paths.normalizeRoot('relative/dir')).toBeNull();
    expect(paths.normalizeRoot('')).toBeNull();
    expect(paths.normalizeRoot(42)).toBeNull();
    expect(paths.normalizeRoot(`/x/${'\u0001'}`)).toBeNull();
    const dir = tempDir('norm');
    expect(paths.normalizeRoot(`${dir}/`)).toBe(paths.normalizeRoot(dir));
  });

  it('pathKey 和归属判断：Windows 盘符路径不分大小写、正反斜杠一样', () => {
    expect(paths.pathKey('D:\\Repo\\App', 'win32')).toBe('d:/repo/app');
    expect(paths.isInsideRoot('D:\\Repo', 'd:/repo/src/a.ts', 'win32')).toBe(true);
    expect(paths.isInsideRoot('D:\\Repo', 'D:\\Repository\\a.ts', 'win32')).toBe(false);
    expect(paths.isInsideRoot('/srv/app', '/srv/app', 'linux')).toBe(true);
    expect(paths.isInsideRoot('/srv/app', '/srv/App/x', 'linux')).toBe(false);
    expect(paths.relativeInRoot('/srv/app', '/srv/app/src/a.ts', 'linux')).toBe('src/a.ts');
    expect(paths.relativeInRoot('/srv/app', '/srv/other', 'linux')).toBeNull();
  });

  it('fengDataRootOf 只在插件数据目录长成「设置/插件数据/<插件>」时往上推', () => {
    expect(paths.fengDataRootOf(join('/feng', '数据', '设置', '插件数据', 'projects'))).toBe(
      join('/feng', '数据'),
    );
    expect(paths.fengDataRootOf('/tmp/whatever')).toBeNull();
  });

  it('资料目录名只收一层文件夹名', () => {
    expect(paths.memoryProjectNameOf('风')).toEqual({ ok: true, value: '风' });
    expect(paths.memoryProjectNameOf('  ')).toEqual({ ok: true, value: null });
    expect(paths.memoryProjectNameOf('a/b').ok).toBe(false);
    expect(paths.memoryProjectNameOf('..').ok).toBe(false);
  });
});

describe('projects 字段校验', () => {
  it('登记要名字、分类和完整路径', () => {
    const root = tempDir('valid');
    expect(validateFields({ name: '', visibility: 'private', rootPath: root }).ok).toBe(false);
    expect(validateFields({ name: '甲', visibility: 'public', rootPath: root }).ok).toBe(false);
    expect(validateFields({ name: '甲', visibility: 'private', rootPath: 'x' }).ok).toBe(false);
    expect(
      validateFields({ name: '甲', visibility: 'private', rootPath: root, gateEnabled: 'yes' }).ok,
    ).toBe(false);
    expect(validateFields({ name: 'x'.repeat(81), visibility: 'private', rootPath: root }).ok).toBe(
      false,
    );
    expect(validateFields({ name: '甲', visibility: 'private', rootPath: root }).ok).toBe(true);
  });

  it('reviveProject 丢掉缺要紧字段的记录，补默认门禁', () => {
    const root = tempDir('revive');
    expect(
      reviveProject({ id: 'bad', name: '甲', rootPath: root, visibility: 'private' }),
    ).toBeNull();
    const revived = reviveProject({
      id: 'p-abc123',
      name: '甲',
      rootPath: root,
      visibility: 'open-source',
    });
    expect(revived?.gateEnabled).toBe(true);
    expect(revived?.readonlyGuard).toBe(false);
  });
});

describe('projects 清单存储', () => {
  it('增删改查都落到插件私有数据目录的 JSON，重开还在', async () => {
    const { store, dataDir } = makeStore();
    const openRoot = tempDir('open');
    const privateRoot = tempDir('private');
    const first = await store.add({
      name: ' 组件库 ',
      rootPath: openRoot,
      visibility: 'open-source',
    });
    const second = await store.add({
      name: '内部工具',
      rootPath: privateRoot,
      visibility: 'private',
      note: '只在本机用',
      memoryProject: '内部工具',
    });
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(first.project.id).toMatch(/^p-[a-z0-9]{6}$/u);
    expect(first.project.name).toBe('组件库');
    expect(first.project.gateEnabled).toBe(true);
    expect(second.project.gateEnabled).toBe(false);
    expect(second.project.memoryProject).toBe('内部工具');

    const file = join(dataDir, '项目清单.json');
    const saved = JSON.parse(readFileSync(file, 'utf8')) as {
      version: number;
      projects: Project[];
    };
    expect(saved.version).toBe(1);
    expect(saved.projects.map((item) => item.name)).toEqual(['组件库', '内部工具']);

    const updated = await store.update(first.project.id, {
      name: '公开组件库',
      readonlyGuard: true,
    });
    expect(updated.ok && updated.project.readonlyGuard).toBe(true);
    expect((await store.get(first.project.id))?.name).toBe('公开组件库');

    expect((await store.remove(second.project.id)).ok).toBe(true);
    expect((await store.list()).map((item) => item.id)).toEqual([first.project.id]);
    // 移出清单不碰磁盘上的项目文件夹。
    expect(existsSync(privateRoot)).toBe(true);

    const reopened = createProjectStore({
      fs: createPluginCapabilities('projects', { pluginDir: tempDir('plugin2'), dataDir }).fs(),
      dataDir,
    });
    expect((await reopened.list()).map((item) => item.name)).toEqual(['公开组件库']);
  });

  it('同一个文件夹不许登记两次', async () => {
    const { store } = makeStore();
    const root = tempDir('dup');
    expect((await store.add({ name: '甲', rootPath: root, visibility: 'private' })).ok).toBe(true);
    const again = await store.add({ name: '乙', rootPath: `${root}/`, visibility: 'open-source' });
    expect(again).toMatchObject({ ok: false, code: 'duplicate' });
  });

  it('换分类没指定门禁开关时跟着新分类的默认走；换文件夹清掉旧体检', async () => {
    const { store } = makeStore();
    const root = tempDir('switch');
    const added = await store.add({ name: '甲', rootPath: root, visibility: 'private' });
    if (!added.ok) throw new Error(added.error);
    await store.setLastGate(added.project.id, {
      at: 5,
      ok: true,
      total: 0,
      scanned: 3,
      truncated: false,
    });
    const opened = await store.update(added.project.id, { visibility: 'open-source' });
    expect(opened.ok && opened.project.gateEnabled).toBe(true);
    expect(opened.ok && opened.project.lastGate?.scanned).toBe(3);
    const manual = await store.update(added.project.id, {
      visibility: 'private',
      gateEnabled: true,
    });
    expect(manual.ok && manual.project.gateEnabled).toBe(true);
    const moved = await store.update(added.project.id, { rootPath: tempDir('switch-new') });
    expect(moved.ok && moved.project.lastGate).toBeNull();
  });

  it('并发写排队，不丢条目', async () => {
    const { store } = makeStore();
    const roots = Array.from({ length: 8 }, (_, index) => tempDir(`many-${index}`));
    const results = await Promise.all(
      roots.map((root, index) =>
        store.add({ name: `项目 ${index}`, rootPath: root, visibility: 'private' }),
      ),
    );
    expect(results.every((item) => item.ok)).toBe(true);
    expect((await store.list()).length).toBe(8);
  });

  it('清单文件坏了：改名留底，从空清单开始', async () => {
    const { store, dataDir, logs } = makeStore(() => 777);
    writeFileSync(join(dataDir, '项目清单.json'), '{not json', 'utf8');
    expect(await store.list()).toEqual([]);
    expect(readdirSync(dataDir)).toContain('项目清单.损坏-777.json');
    expect(logs.join('\n')).toContain('改名留底');
    expect(
      (await store.add({ name: '甲', rootPath: tempDir('after-bad'), visibility: 'private' })).ok,
    ).toBe(true);
  });

  it('改不存在的项目回找不到', async () => {
    const { store } = makeStore();
    expect(await store.update('p-zzzzzz', { name: '甲' })).toMatchObject({
      ok: false,
      code: 'not-found',
    });
    expect(await store.remove('p-zzzzzz')).toMatchObject({ ok: false, code: 'not-found' });
  });
});
