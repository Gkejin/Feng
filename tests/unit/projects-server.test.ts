import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities';

type Listener = (payload: unknown) => void;

interface Registry {
  list(): Promise<Record<string, unknown>[]>;
  get(id: string): Promise<Record<string, unknown> | null>;
  findByPath(path: string): Promise<Record<string, unknown> | null>;
  rulesForPath(path: string): Promise<{
    projectId: string;
    visibility: string;
    gate: string;
    readonlyGuard: boolean;
    firstLine: string[];
    memoryProject: string | null;
  } | null>;
  runGate(projectId: string, files?: string[]): Promise<Record<string, unknown>>;
}

const serverUrl = new URL('../../plugins/projects/server/index.mjs', import.meta.url).href;
const { default: apply } = (await import(serverUrl)) as {
  default: (ctx: unknown, resources: Record<string, unknown>) => () => void;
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

const FAKE_TOKEN = `${['gh', 'p_'].join('')}${'Z9y8X7w6'.repeat(5)}`;
const USER_DIR = ['C:', 'Users', 'zhangsan', 'a.txt'].join('\\');
const PRIVATE_WORD = 'lanqiao-dev';

function write(root: string, relative: string, text: string): void {
  const target = join(root, ...relative.split('/'));
  mkdirSync(join(target, '..'), { recursive: true });
  writeFileSync(target, text);
}

/** 搭一个插件运行环境：事件总线、真实的作用域文件能力、假的外壳代办。 */
function boot(options: { picks?: (string | null)[]; rulesPath?: string } = {}) {
  const fengData = tempDir('feng-data');
  const dataDir = join(fengData, '设置', '插件数据', 'projects');
  mkdirSync(dataDir, { recursive: true });
  const memoryRoot = join(fengData, '我的', '项目');
  mkdirSync(memoryRoot, { recursive: true });
  const wordsFile = join(fengData, '设置', '私人词.txt');
  writeFileSync(wordsFile, `# 本机私人词\n${PRIVATE_WORD}\n`);
  const pluginDir = tempDir('plugin');
  const capabilities = createPluginCapabilities('projects', { pluginDir, dataDir });
  const listeners = new Map<string, Set<Listener>>();
  const emitted: { type: string; payload: Record<string, unknown> }[] = [];
  const cleanups: (() => void)[] = [];
  const picks = [...(options.picks ?? [])];
  const hostCalls: { op: string; args: Record<string, unknown> }[] = [];
  let registry: Registry | null = null;

  const ctx = {
    on(type: string, listener: Listener) {
      const set = listeners.get(type) ?? new Set<Listener>();
      set.add(listener);
      listeners.set(type, set);
      return () => set.delete(listener);
    },
    emit(type: string, payload: Record<string, unknown>) {
      emitted.push({ type, payload });
      for (const listener of listeners.get(type) ?? []) listener(payload);
    },
    effect(fn: () => (() => void) | void) {
      const cleanup = fn();
      if (typeof cleanup === 'function') cleanups.push(cleanup);
    },
    fs: (scope?: { allow?: string[]; readonlyAllow?: string[] }) => capabilities.fs(scope),
  };
  const dispose = apply(ctx, {
    dataDir,
    privateWordsFile: wordsFile,
    ...(options.rulesPath === undefined
      ? {}
      : {
          // 照基座设置服务的真实形状：all() 回 { values }。
          settingsService: { all: () => ({ values: { 'memory.rulesPath': options.rulesPath } }) },
        }),
    askHost: (op: string, args: Record<string, unknown>) => {
      hostCalls.push({ op, args });
      if (op === 'pickFolder') {
        const next = picks.shift();
        return Promise.resolve(
          next === null || next === undefined ? { canceled: true } : { path: next },
        );
      }
      return Promise.resolve({ path: args['path'] });
    },
    provide: (name: string, service: Registry) => {
      if (name === 'registry') registry = service;
      return { dispose: () => undefined };
    },
  });

  let sequence = 0;
  async function command(
    op: string,
    fields: Record<string, unknown> = {},
  ): Promise<Record<string, unknown>> {
    sequence += 1;
    const requestId = `t-${sequence}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`等 ${op} 回执超时`)), 5000);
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
    fengData,
    dataDir,
    memoryRoot,
    command,
    emitted,
    hostCalls,
    get registry(): Registry {
      if (registry === null) throw new Error('没提供 registry');
      return registry;
    },
    close() {
      dispose();
      for (const cleanup of cleanups) cleanup();
    },
  };
}

describe('projects 插件后端', () => {
  it('设置里选了别处的记忆文件夹：同名资料按那里的「项目」找，选的是其中一份文件也认（复审 2026-12-15）', async () => {
    const memory = tempDir('memory');
    const root = tempDir('repo');
    const name = root.split(/[\\/]/u).at(-1) ?? '';
    mkdirSync(join(memory, '项目', name), { recursive: true });
    writeFileSync(join(memory, '通用记忆.md'), '# 记忆\n');

    const byFolder = boot({ rulesPath: memory });
    const a = await byFolder.command('projects.inspect', { path: root });
    expect((a['folder'] as { memoryProject: string | null }).memoryProject).toBe(name);
    byFolder.close();

    const byFile = boot({ rulesPath: join(memory, '通用记忆.md') });
    const b = await byFile.command('projects.inspect', { path: root });
    expect((b['folder'] as { memoryProject: string | null }).memoryProject).toBe(name);
    byFile.close();

    // 没选记忆文件夹、默认「我的/项目」里也没有：不认。
    const none = boot();
    const c = await none.command('projects.inspect', { path: root });
    expect((c['folder'] as { memoryProject: string | null }).memoryProject).toBeNull();
    none.close();
  });

  it('选文件夹登记：自动填名字、认出版本库和说明文件、匹配记忆仓库同名资料', async () => {
    const root = tempDir('repo');
    const env = boot({ picks: [root] });
    mkdirSync(join(root, '.git'));
    write(root, 'README.md', '# x\n');
    const name = root.split(/[\\/]/u).at(-1) ?? '';
    mkdirSync(join(env.memoryRoot, name));
    const inspected = await env.command('projects.inspect', { pick: true });
    expect(inspected['ok']).toBe(true);
    expect(inspected['folder']).toMatchObject({
      status: 'ok',
      suggestedName: name,
      isGit: true,
      hasReadme: true,
      hasAgents: false,
      memoryProject: name,
      registeredId: null,
    });
    expect(env.hostCalls[0]?.op).toBe('pickFolder');

    const added = await env.command('projects.add', {
      path: root,
      name: '示例组件库',
      visibility: 'open-source',
      memoryProject: name,
    });
    expect(added['ok']).toBe(true);
    expect(added['project']).toMatchObject({
      name: '示例组件库',
      visibility: 'open-source',
      status: 'ok',
    });
    // 清单变了要推一条变更事件给界面。
    expect(
      env.emitted.some(
        (item) =>
          (item.payload['state'] as Record<string, unknown> | undefined)?.['changed'] === true,
      ),
    ).toBe(true);

    const listed = await env.command('projects.list');
    expect((listed['projects'] as unknown[]).length).toBe(1);
    // 登记只写插件私有数据目录，不往项目文件夹和记忆仓库写东西。
    expect(existsSync(join(env.dataDir, '项目清单.json'))).toBe(true);
    expect(existsSync(join(root, '项目清单.json'))).toBe(false);
    env.close();
  });

  it('选文件夹时点了取消回 canceled', async () => {
    const env = boot({ picks: [null] });
    expect(await env.command('projects.inspect', { pick: true })).toMatchObject({
      ok: true,
      canceled: true,
    });
    env.close();
  });

  it('不让登记整块磁盘和风自己数据文件夹里的路径，不存在的文件夹也不收', async () => {
    const env = boot();
    const inData = join(env.fengData, '我的', '项目', 'x');
    mkdirSync(inData, { recursive: true });
    const blocked = await env.command('projects.add', {
      path: inData,
      name: '甲',
      visibility: 'private',
    });
    expect(blocked).toMatchObject({ ok: false });
    expect(String(blocked['error'])).toContain('风自己的数据文件夹');
    const disk = await env.command('projects.inspect', {
      path: process.platform === 'win32' ? 'C:\\' : '/',
    });
    expect(String(disk['error'])).toContain('整块磁盘');
    const gone = await env.command('projects.add', {
      path: join(tempDir('gone'), 'nope'),
      name: '甲',
      visibility: 'private',
    });
    expect(gone).toMatchObject({ ok: false, code: 'missing' });
    env.close();
  });

  it('目录挪走后卡片标路径找不到，重新定位后恢复，记录不丢', async () => {
    const env = boot();
    const parent = tempDir('move');
    const root = join(parent, 'app');
    mkdirSync(root);
    const added = await env.command('projects.add', {
      path: root,
      name: '甲',
      visibility: 'private',
    });
    const id = (added['project'] as { id: string }).id;
    rmSync(root, { recursive: true });
    const checked = await env.command('projects.check', { id });
    expect(checked['project']).toMatchObject({ status: 'missing' });
    const revealed = await env.command('projects.reveal', { id });
    expect(revealed).toMatchObject({ ok: false, code: 'missing' });

    const moved = join(parent, 'app-moved');
    mkdirSync(moved);
    const relocated = await env.command('projects.relocate', { id, path: moved });
    expect(relocated['project']).toMatchObject({ status: 'ok', id });
    expect((await env.command('projects.reveal', { id }))['ok']).toBe(true);
    expect(env.hostCalls.at(-1)).toMatchObject({ op: 'revealPath' });
    env.close();
  });

  it('编辑不收路径；移出清单不删磁盘上的文件夹', async () => {
    const env = boot();
    const root = tempDir('edit');
    write(root, 'keep.txt', 'x');
    const added = await env.command('projects.add', {
      path: root,
      name: '甲',
      visibility: 'private',
    });
    const id = (added['project'] as { id: string }).id;
    const updated = await env.command('projects.update', {
      id,
      patch: { name: '乙', note: '一句话', rootPath: tempDir('ignored') },
    });
    expect(updated['project']).toMatchObject({
      name: '乙',
      note: '一句话',
      rootPath: (added['project'] as { rootPath: string }).rootPath,
    });
    expect((await env.command('projects.remove', { id }))['ok']).toBe(true);
    expect(existsSync(join(root, 'keep.txt'))).toBe(true);
    expect((await env.command('projects.list'))['projects']).toEqual([]);
    env.close();
  });

  it('体检跑着时插件关掉：停下不往下查，不写清单、不记结果（复审 2026-12-15）', async () => {
    const env = boot();
    const open = tempDir('gate-dispose');
    for (let i = 0; i < 300; i += 1) write(open, `src/f${i}.ts`, `export const v${i} = ${i};\n`);
    write(open, 'src/z.ts', `const t = '${FAKE_TOKEN}';\n`);
    const added = await env.command('projects.add', {
      path: open,
      name: '开',
      visibility: 'open-source',
    });
    const id = (added['project'] as { id: string }).id;
    const running = env.registry.runGate(id);
    env.close();
    const result = await running;
    expect(result).toMatchObject({ ok: false });
    expect(String(result['error'])).toContain('关掉');
    expect((await env.registry.get(id))?.['lastGate']).toBeNull();
  });

  it('公开体检只给开源项目；结果逐条定位、不回显原文，摘要记进清单', async () => {
    const env = boot();
    const open = tempDir('gate-open');
    write(open, 'src/a.ts', `const t = '${FAKE_TOKEN}';\n`);
    write(open, 'docs/b.md', `第一行\n${USER_DIR}\n作者 ${PRIVATE_WORD}\n`);
    const priv = tempDir('gate-private');
    const openAdded = await env.command('projects.add', {
      path: open,
      name: '开',
      visibility: 'open-source',
    });
    const privAdded = await env.command('projects.add', {
      path: priv,
      name: '私',
      visibility: 'private',
    });
    const openId = (openAdded['project'] as { id: string }).id;
    const privId = (privAdded['project'] as { id: string }).id;

    expect(await env.command('projects.gate', { id: privId })).toMatchObject({ ok: false });

    const result = await env.command('projects.gate', { id: openId });
    expect(result).toMatchObject({ ok: true, passed: false, total: 3 });
    const issues = result['issues'] as { kind: string; file: string; line: number }[];
    expect(issues.map((issue) => `${issue.kind}@${issue.file}:${issue.line}`).sort()).toEqual(
      ['secret@src/a.ts:1', 'local-path@docs/b.md:2', 'private-word@docs/b.md:3'].sort(),
    );
    const shown = JSON.stringify(result);
    expect(shown).not.toContain(FAKE_TOKEN);
    expect(shown).not.toContain(PRIVATE_WORD);
    expect(shown).not.toContain('zhangsan');

    const after = await env.command('projects.check', { id: openId });
    expect(after['project']).toMatchObject({ lastGate: { ok: false, total: 3 } });
    // 日志只写编号，不写本机路径。
    const logs = env.emitted
      .filter((item) => item.type === 'plugin/log')
      .map((item) => String(item.payload['message']));
    expect(logs.some((line) => line.includes(open))).toBe(false);
    env.close();
  });

  it('registry：按路径找项目、给派活规矩，嵌套登记取最深的', async () => {
    const env = boot();
    const outer = tempDir('rules');
    const inner = join(outer, 'packages', 'core');
    mkdirSync(inner, { recursive: true });
    await env.command('projects.add', { path: outer, name: '外层', visibility: 'private' });
    const innerAdded = await env.command('projects.add', {
      path: inner,
      name: '内层',
      visibility: 'open-source',
      readonlyGuard: true,
      memoryProject: '内层',
    });
    const innerId = (innerAdded['project'] as { id: string }).id;

    const registry = env.registry;
    expect((await registry.list()).length).toBe(2);
    expect((await registry.findByPath(join(inner, 'src', 'x.ts')))?.['id']).toBe(innerId);
    expect((await registry.findByPath(join(outer, 'README.md')))?.['name']).toBe('外层');
    expect(await registry.findByPath(tempDir('unregistered'))).toBeNull();
    expect(await registry.rulesForPath('relative/path')).toBeNull();

    const openRules = await registry.rulesForPath(join(inner, 'src'));
    expect(openRules).toMatchObject({
      projectId: innerId,
      visibility: 'open-source',
      gate: 'full',
      readonlyGuard: true,
      memoryProject: '内层',
    });
    expect(openRules?.firstLine.join('')).toContain('公开的开源仓库');
    expect(openRules?.firstLine.join('')).toContain('只读保护');

    const privateRules = await registry.rulesForPath(outer);
    expect(privateRules).toMatchObject({
      visibility: 'private',
      gate: 'secrets',
      readonlyGuard: false,
    });
    expect(privateRules?.firstLine.join('')).toContain('AGENTS.md');
    expect(privateRules?.firstLine.join('')).not.toContain('公开');
    env.close();
  });

  it('registry.runGate 增量检查：开源拦本机路径，同一路径在私人项目里不误拦', async () => {
    const env = boot();
    const open = tempDir('inc-open');
    const priv = tempDir('inc-private');
    for (const root of [open, priv]) write(root, 'src/changed.ts', `// ${USER_DIR}\n`);
    const openId = (
      (await env.command('projects.add', { path: open, name: '开', visibility: 'open-source' }))[
        'project'
      ] as { id: string }
    ).id;
    const privId = (
      (await env.command('projects.add', { path: priv, name: '私', visibility: 'private' }))[
        'project'
      ] as { id: string }
    ).id;

    const blocked = await env.registry.runGate(openId, ['src/changed.ts']);
    expect(blocked).toMatchObject({ ok: true, passed: false, mode: 'full' });
    expect(blocked['issues']).toEqual([
      { kind: 'local-path', file: 'src/changed.ts', line: 1, message: '出现本机用户目录' },
    ]);

    const passed = await env.registry.runGate(privId, ['src/changed.ts']);
    expect(passed).toMatchObject({ ok: true, passed: true, mode: 'secrets', total: 0 });

    // 增量检查不改清单里的体检摘要。
    expect((await env.registry.get(openId))?.['lastGate']).toBeNull();
    expect(await env.registry.runGate('p-nothere', [])).toMatchObject({
      ok: false,
      code: 'not-found',
    });
    env.close();
  });

  it('认不出的命令回中文提示', async () => {
    const env = boot();
    const reply = await env.command('projects.nope');
    expect(reply['ok']).toBe(false);
    expect(String(reply['error'])).toMatch(/[\u4e00-\u9fff]/u);
    env.close();
  });
});
