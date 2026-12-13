/**
 * M4-安1 验收：三种越权行为在装载阶段失败并返回带插件名/原因的 AppError；
 * scope 能力本身的收窄口径也有单测覆盖。
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AppError, type PluginManifestLike } from '@feng/contracts';
import {
  CAPABILITY_ERROR_CODES,
  CAP_ERROR_DB_OUT_OF_SCOPE,
  CAP_ERROR_FORBIDDEN_IMPORT,
  CAP_ERROR_FS_OUT_OF_SCOPE,
  CAP_ERROR_FS_TRASH_UNAVAILABLE,
  CAP_ERROR_NET_NOT_ALLOWED,
  CAP_FS_READ_LIMIT_BYTES,
  createPluginCapabilities,
  resolveReadonlyPaths,
} from './capabilities';
import { createUtilityProcessHost } from './host/utility-process-host';

const hostEntry = join(process.cwd(), 'plugins', 'plugin-host', 'main.ts');
const probeRoot = join(process.cwd(), 'plugins', '__tests__', '越权探针');

// 登记探针起的宿主，afterEach 统一回收，断言失败或超时也不留子进程。
const spawnedHosts: { dispose: () => Promise<void> }[] = [];
afterEach(async () => {
  for (const h of spawnedHosts.splice(0)) {
    await h.dispose().catch(() => undefined);
  }
});

function makeProbe(dir: string, id: string) {
  const dataDir = mkdtempSync(join(tmpdir(), `assistant-cap-${id}-`));
  const host = createUtilityProcessHost({
    pluginId: id,
    pluginDir: join(probeRoot, dir),
    serverEntry: join(probeRoot, dir, 'server', 'index.mjs'),
    dataDir,
    inject: [],
    hostEntry,
  });
  spawnedHosts.push(host);
  const manifest: PluginManifestLike = {
    id,
    server: 'server/index.mjs',
    requires: [],
    provides: [],
  };
  return { host, manifest };
}

async function expectFailure(
  promise: Promise<unknown>,
  code: string,
  pluginId: string,
): Promise<void> {
  await promise.then(
    () => {
      throw new Error('越权没被拒绝');
    },
    (error: unknown) => {
      expect(error).toMatchObject({ name: 'AppError', code });
      expect(error instanceof Error ? error.message : String(error)).toContain(pluginId);
    },
  );
}

describe('作用域文件接口新增四方法', () => {
  it('exists / mkdir（递归）/ remove（递归）/ realpath 在作用域内可用', async () => {
    const root = mkdtempSync(join(tmpdir(), 'assistant-fs-extra-'));
    const pluginDir = join(root, 'plugin');
    const dataDir = join(root, 'data');
    mkdirSync(dataDir, { recursive: true });
    const fs = createPluginCapabilities('p', { pluginDir, dataDir }).fs();

    expect(await fs.exists('nested/deep/file.txt')).toBe(false);
    await fs.mkdir('nested/deep');
    await fs.writeText('nested/deep/file.txt', 'content');
    expect(await fs.exists('nested/deep')).toBe(true);
    expect(await fs.realpath('nested/deep/file.txt')).toBe(
      realpathSync(join(dataDir, 'nested', 'deep', 'file.txt')),
    );

    await fs.remove('nested', { recursive: true });
    expect(await fs.exists('nested')).toBe(false);
    expect(await fs.exists('nested/deep/file.txt')).toBe(false);
  });

  it('四方法越界一律报 CAPABILITY_FS_OUT_OF_SCOPE，不碰外部文件', async () => {
    const root = mkdtempSync(join(tmpdir(), 'assistant-fs-deny-'));
    const pluginDir = join(root, 'plugin');
    const dataDir = join(root, 'data');
    const outside = join(root, 'outside');
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, 'secret.txt'), 'secret');
    const fs = createPluginCapabilities('p', { pluginDir, dataDir }).fs();

    await expect(fs.exists('../outside/secret.txt')).rejects.toMatchObject({
      code: CAP_ERROR_FS_OUT_OF_SCOPE,
    });
    await expect(fs.mkdir('../outside/new-dir')).rejects.toMatchObject({
      code: CAP_ERROR_FS_OUT_OF_SCOPE,
    });
    await expect(fs.remove('../outside/secret.txt')).rejects.toMatchObject({
      code: CAP_ERROR_FS_OUT_OF_SCOPE,
    });
    await expect(fs.realpath('../outside/secret.txt')).rejects.toMatchObject({
      code: CAP_ERROR_FS_OUT_OF_SCOPE,
    });

    expect(existsSync(join(outside, 'secret.txt'))).toBe(true);
    expect(existsSync(join(outside, 'new-dir'))).toBe(false);
  });
});

describe('作用域文件接口：trash 送回收站', () => {
  it('作用域内正常路径调到回收站函数，传的是解析后的绝对路径，文件没被永久删除', async () => {
    const root = mkdtempSync(join(tmpdir(), 'assistant-fs-trash-'));
    const pluginDir = join(root, 'plugin');
    const dataDir = join(root, 'data');
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(join(dataDir, 'record.txt'), 'keep');
    const trashed: string[] = [];
    const trash = (path: string): Promise<void> => {
      trashed.push(path);
      return Promise.resolve();
    };
    const fs = createPluginCapabilities('p', { pluginDir, dataDir, trash }).fs();

    await fs.trash('record.txt');

    // 交给回收站的是 resolveWrite 解析出来的绝对路径，不是原样字符串。
    expect(trashed).toEqual([resolve(dataDir, 'record.txt')]);
    // 假回收站没真删：文件原样留在盘上，说明 trash 只把路径交出去，不当永久删除。
    expect(readFileSync(join(dataDir, 'record.txt'), 'utf8')).toBe('keep');
  });

  it('越界路径按 remove 同一套拒绝，不调回收站函数、外部文件不动', async () => {
    const root = mkdtempSync(join(tmpdir(), 'assistant-fs-trash-deny-'));
    const pluginDir = join(root, 'plugin');
    const dataDir = join(root, 'data');
    const outside = join(root, 'outside');
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, 'secret.txt'), 'secret');
    const trashed: string[] = [];
    const trash = (path: string): Promise<void> => {
      trashed.push(path);
      return Promise.resolve();
    };
    const fs = createPluginCapabilities('p', { pluginDir, dataDir, trash }).fs();

    await expect(fs.trash(join(outside, 'secret.txt'))).rejects.toMatchObject({
      code: CAP_ERROR_FS_OUT_OF_SCOPE,
    });
    // 越界在碰回收站之前就拒掉，绝不用「送回收站」把外部文件挪走。
    expect(trashed).toEqual([]);
    expect(readFileSync(join(outside, 'secret.txt'), 'utf8')).toBe('secret');
  });

  it('回收站函数抛错时 trash 抛错、文件原样保留', async () => {
    const root = mkdtempSync(join(tmpdir(), 'assistant-fs-trash-fail-'));
    const pluginDir = join(root, 'plugin');
    const dataDir = join(root, 'data');
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(join(dataDir, 'keep.txt'), 'keep');
    const trash = (): Promise<void> =>
      Promise.reject(new AppError(CAP_ERROR_FS_TRASH_UNAVAILABLE, '回收站不可用，文件保留'));
    const fs = createPluginCapabilities('p', { pluginDir, dataDir, trash }).fs();

    await expect(fs.trash('keep.txt')).rejects.toMatchObject({
      code: CAP_ERROR_FS_TRASH_UNAVAILABLE,
    });
    // 回收站失败不降级成永久删除：文件还在。
    expect(readFileSync(join(dataDir, 'keep.txt'), 'utf8')).toBe('keep');
  });

  it('只读根里的路径同样按越界拒绝（与 remove 同一套），不调回收站', async () => {
    const root = mkdtempSync(join(tmpdir(), 'assistant-fs-trash-readonly-'));
    const pluginDir = join(root, 'plugin');
    const dataDir = join(root, 'data');
    const declared = join(root, 'declared');
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(declared, { recursive: true });
    writeFileSync(join(declared, 'asset.bin'), 'asset');
    const trashed: string[] = [];
    const trash = (path: string): Promise<void> => {
      trashed.push(path);
      return Promise.resolve();
    };
    const fs = createPluginCapabilities('p', {
      pluginDir,
      dataDir,
      readonlyAllow: [declared],
      trash,
    }).fs();

    await expect(fs.trash(join(declared, 'asset.bin'))).rejects.toMatchObject({
      code: CAP_ERROR_FS_OUT_OF_SCOPE,
    });
    expect(trashed).toEqual([]);
    expect(readFileSync(join(declared, 'asset.bin'), 'utf8')).toBe('asset');
  });
});

describe('M4-安 1 三种越权探针：装载阶段失败，不静默降级', () => {
  it('读隔壁插件目录：ctx.fs 越界，AppError 带插件名与原因', async () => {
    const { host, manifest } = makeProbe('读隔壁插件目录', 'read-neighbor');
    await host.start(manifest);
    await expectFailure(
      host.invoke('invoke', { channel: 'ping' }),
      CAP_ERROR_FS_OUT_OF_SCOPE,
      'read-neighbor',
    );
    await host.dispose();
  });

  it('开共用数据库：ctx.db 不带本插件前缀，AppError 带插件名与原因', async () => {
    const { host, manifest } = makeProbe('开共用数据库', 'shared-db');
    await host.start(manifest);
    await expectFailure(
      host.invoke('invoke', { channel: 'ping' }),
      CAP_ERROR_DB_OUT_OF_SCOPE,
      'shared-db',
    );
    await host.dispose();
  });

  it('node:child_process 拉进程：模块解析器中途抛 AppError', async () => {
    const { host, manifest } = makeProbe('拉进程', 'child-process');
    await host.start(manifest);
    await expectFailure(
      host.invoke('invoke', { channel: 'ping' }),
      CAP_ERROR_FORBIDDEN_IMPORT,
      'child-process',
    );
    await host.dispose();
  });
});

describe('M4-安 1 scope 能力收窄', () => {
  it('ctx.fs 相对路径落在私有目录，绝对路径越界被拒', async () => {
    const root = mkdtempSync(join(tmpdir(), 'assistant-fs-'));
    const pluginDir = join(root, 'plugin');
    const dataDir = join(root, 'data');
    mkdirSync(dataDir, { recursive: true });
    const fs = createPluginCapabilities('p', { pluginDir, dataDir }).fs();
    const inside = fs.resolve('note.txt');
    expect(inside).toBe(join(dataDir, 'note.txt'));
    await fs.writeText('note.txt', 'ok');
    await expect(fs.readText('note.txt')).resolves.toBe('ok');
    expect(() => fs.resolve('../../outside/secret.txt')).toThrow(AppError);
  });

  it('目录链接只能指向只读白名单，且不能覆盖私有目录里的已有路径', async () => {
    const root = mkdtempSync(join(tmpdir(), 'assistant-fs-link-'));
    const pluginDir = join(root, 'plugin');
    const dataDir = join(root, 'data');
    const source = join(root, 'repo', 'node_modules');
    const outside = join(root, 'outside');
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(source, { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(source, 'dependency.txt'), '依赖');
    writeFileSync(join(outside, 'secret.txt'), 'secret');
    const fs = createPluginCapabilities('p', { pluginDir, dataDir }).fs({
      readonlyAllow: [join(root, 'repo')],
    });

    await fs.linkDirectory('worktree/node_modules', source);
    expect(await fs.readText('worktree/node_modules/dependency.txt')).toBe('依赖');
    await expect(fs.linkDirectory('worktree/node_modules', source)).rejects.toMatchObject({
      code: CAP_ERROR_FS_OUT_OF_SCOPE,
    });
    await expect(fs.linkDirectory('bad-link', outside)).rejects.toMatchObject({
      code: CAP_ERROR_FS_OUT_OF_SCOPE,
    });
    await expect(fs.linkDirectory(join(outside, 'link'), source)).rejects.toMatchObject({
      code: CAP_ERROR_FS_OUT_OF_SCOPE,
    });
    expect(readFileSync(join(outside, 'secret.txt'), 'utf8')).toBe('secret');
  });

  it('ctx.db 只给本插件前缀的表句柄', () => {
    const root = mkdtempSync(join(tmpdir(), 'assistant-db-'));
    const caps = createPluginCapabilities('p', { pluginDir: root, dataDir: root });
    expect(caps.db().table).toBe('p_');
    try {
      caps.db({ tablePrefix: 'shared_' });
      throw new Error('越权表句柄没被拒绝');
    } catch (error: unknown) {
      expect(error).toMatchObject({ name: 'AppError', code: CAP_ERROR_DB_OUT_OF_SCOPE });
      expect(error instanceof Error ? error.message : String(error)).toContain('shared_');
    }
    expect(() => caps.db({ tablePrefix: 'p_notes' })).not.toThrow();
  });

  it('ctx.net 默认空 allowlist，只绑回环且要求 scope 放行', async () => {
    const root = mkdtempSync(join(tmpdir(), 'assistant-net-'));
    const caps = createPluginCapabilities('p', { pluginDir: root, dataDir: root });
    await expect(caps.net().listen('127.0.0.1', 0)).rejects.toMatchObject({
      code: CAP_ERROR_NET_NOT_ALLOWED,
    });
    await expect(caps.net({ allow: ['127.0.0.1'] }).listen('0.0.0.0', 0)).rejects.toMatchObject({
      code: CAP_ERROR_NET_NOT_ALLOWED,
    });
    const server = await caps.net({ allow: ['127.0.0.1'] }).listen('127.0.0.1', 0);
    expect(server.port).toBeGreaterThan(0);
    await server.dispose();
  });

  it('错误码表齐全', () => {
    expect(CAPABILITY_ERROR_CODES).toContain(CAP_ERROR_FS_OUT_OF_SCOPE);
    expect(CAPABILITY_ERROR_CODES).toContain(CAP_ERROR_DB_OUT_OF_SCOPE);
    expect(CAPABILITY_ERROR_CODES).toContain(CAP_ERROR_NET_NOT_ALLOWED);
    expect(CAPABILITY_ERROR_CODES).toContain(CAP_ERROR_FORBIDDEN_IMPORT);
  });
});

describe('作用域文件接口：rename 与清单只读路径', () => {
  it('原子写完整覆盖目标并清理随机临时文件', async () => {
    const root = mkdtempSync(join(tmpdir(), 'assistant-fs-atomic-'));
    const fs = createPluginCapabilities('atomic', { pluginDir: root, dataDir: root }).fs();
    await fs.writeTextAtomic('doc.txt', '第一版');
    await fs.writeTextAtomic('doc.txt', '第二版');
    expect(readFileSync(join(root, 'doc.txt'), 'utf8')).toBe('第二版');
    expect(readdirSync(root)).toEqual(['doc.txt']);
  });

  it('rename 同盘原子覆盖目标，源消失且新内容完整', async () => {
    const root = mkdtempSync(join(tmpdir(), 'assistant-fs-rename-'));
    const pluginDir = join(root, 'plugin');
    const dataDir = join(root, 'data');
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(join(dataDir, 'temp.txt'), 'new-content');
    writeFileSync(join(dataDir, 'doc.txt'), 'old-content-long');
    const fs = createPluginCapabilities('p', { pluginDir, dataDir }).fs();

    await fs.rename('temp.txt', 'doc.txt');
    expect(existsSync(join(dataDir, 'temp.txt'))).toBe(false);
    await expect(fs.readText('doc.txt')).resolves.toBe('new-content');
  });

  it('rename 越界：两端都要在作用域内，外部文件不动', async () => {
    const root = mkdtempSync(join(tmpdir(), 'assistant-fs-rename-deny-'));
    const pluginDir = join(root, 'plugin');
    const dataDir = join(root, 'data');
    const outside = join(root, 'outside');
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(dataDir, 'inside.txt'), 'inside');
    writeFileSync(join(outside, 'secret.txt'), 'secret');
    const fs = createPluginCapabilities('p', { pluginDir, dataDir }).fs();

    await expect(fs.rename('inside.txt', '../outside/moved.txt')).rejects.toMatchObject({
      code: CAP_ERROR_FS_OUT_OF_SCOPE,
    });
    await expect(fs.rename('../outside/secret.txt', 'stolen.txt')).rejects.toMatchObject({
      code: CAP_ERROR_FS_OUT_OF_SCOPE,
    });
    expect(existsSync(join(outside, 'secret.txt'))).toBe(true);
    expect(existsSync(join(outside, 'moved.txt'))).toBe(false);
    expect(existsSync(join(dataDir, 'inside.txt'))).toBe(true);
  });

  it('清单声明的只读路径可读，写/删/改名/建目录都被拒', async () => {
    const root = mkdtempSync(join(tmpdir(), 'assistant-fs-readonly-'));
    const pluginDir = join(root, 'plugin');
    const dataDir = join(root, 'data');
    const declared = join(root, 'declared');
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(declared, { recursive: true });
    writeFileSync(join(declared, 'package.json'), '{"entry":"dist/index.js"}');
    const fs = createPluginCapabilities('p', {
      pluginDir,
      dataDir,
      readonlyAllow: [declared],
    }).fs();

    await expect(fs.readText(join(declared, 'package.json'))).resolves.toContain('dist/index.js');
    await expect(fs.list(declared)).resolves.toContain('package.json');
    await expect(fs.exists(join(declared, 'package.json'))).resolves.toBe(true);
    await expect(fs.realpath(join(declared, 'package.json'))).resolves.toBe(
      realpathSync(join(declared, 'package.json')),
    );
    await expect(fs.writeText(join(declared, 'new.txt'), 'x')).rejects.toMatchObject({
      code: CAP_ERROR_FS_OUT_OF_SCOPE,
    });
    await expect(fs.mkdir(join(declared, 'sub'))).rejects.toMatchObject({
      code: CAP_ERROR_FS_OUT_OF_SCOPE,
    });
    await expect(fs.remove(join(declared, 'package.json'))).rejects.toMatchObject({
      code: CAP_ERROR_FS_OUT_OF_SCOPE,
    });
    await expect(fs.rename(join(declared, 'package.json'), 'stolen.json')).rejects.toMatchObject({
      code: CAP_ERROR_FS_OUT_OF_SCOPE,
    });
    expect(existsSync(join(declared, 'package.json'))).toBe(true);
    expect(existsSync(join(declared, 'new.txt'))).toBe(false);
  });

  it('没声明的目录一律 CAPABILITY_FS_OUT_OF_SCOPE', async () => {
    const root = mkdtempSync(join(tmpdir(), 'assistant-fs-undeclared-'));
    const pluginDir = join(root, 'plugin');
    const dataDir = join(root, 'data');
    const outside = join(root, 'outside');
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, 'secret.txt'), 'secret');
    const fs = createPluginCapabilities('p', { pluginDir, dataDir }).fs();

    await expect(fs.readText(join(outside, 'secret.txt'))).rejects.toMatchObject({
      code: CAP_ERROR_FS_OUT_OF_SCOPE,
    });
    await expect(fs.list(outside)).rejects.toMatchObject({ code: CAP_ERROR_FS_OUT_OF_SCOPE });
    await expect(fs.exists(join(outside, 'secret.txt'))).rejects.toMatchObject({
      code: CAP_ERROR_FS_OUT_OF_SCOPE,
    });
  });

  it('环境变量未设时跳过声明并给提示；依赖包名从插件目录展开', () => {
    const pluginDir = join(process.cwd(), 'plugins', 'member-claude');
    const expanded = resolveReadonlyPaths(
      'member-claude',
      pluginDir,
      ['cross-spawn', '%NO_SUCH_ENV_FOR_TEST%/Marvis/Application'],
      {},
    );
    expect(expanded.paths[0]).toContain(join('node_modules', 'cross-spawn'));
    expect(existsSync(expanded.paths[0] ?? '')).toBe(true);
    expect(expanded.notices).toHaveLength(1);
    expect(expanded.notices[0]).toContain('NO_SUCH_ENV_FOR_TEST');
    expect(expanded.notices[0]).toContain('跳过');

    const withEnv = resolveReadonlyPaths(
      'member-marvis',
      pluginDir,
      ['%ProgramFiles%/Tencent/Marvis/Application'],
      { ProgramFiles: 'D:/Program Files' },
    );
    expect(withEnv.paths).toEqual([join('D:\\Program Files', 'Tencent', 'Marvis', 'Application')]);
    expect(withEnv.notices).toEqual([]);
  });

  it('变量名带圆括号的 %PROGRAMFILES(X86)%/x 能展开（大小写不敏感）', () => {
    const pluginDir = join(process.cwd(), 'plugins', 'health');
    // 实际 Windows 环境变量名大小写与声明不同，且带括号。
    const expanded = resolveReadonlyPaths('health', pluginDir, ['%PROGRAMFILES(X86)%/x'], {
      'ProgramFiles(x86)': 'C:/Program Files (x86)',
    });
    expect(expanded.paths).toEqual([join('C:\\Program Files (x86)', 'x')]);
    expect(expanded.notices).toEqual([]);
  });

  it('变量名带圆括号但环境变量不存在时跳过并给提示', () => {
    const pluginDir = join(process.cwd(), 'plugins', 'health');
    const expanded = resolveReadonlyPaths(
      'health',
      pluginDir,
      ['%PROGRAMFILES(X86)%/Tencent/Marvis/Application'],
      {},
    );
    expect(expanded.paths).toEqual([]);
    expect(expanded.notices).toHaveLength(1);
    expect(expanded.notices[0]).toContain('PROGRAMFILES(X86)');
    expect(expanded.notices[0]).toContain('跳过');
  });
});

describe('作用域文件接口：size', () => {
  it('size 返回作用域内文件的字节数，只读白名单里的也能看', async () => {
    const root = mkdtempSync(join(tmpdir(), 'assistant-fs-size-'));
    const pluginDir = join(root, 'plugin');
    const dataDir = join(root, 'data');
    const declared = join(root, 'declared');
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(declared, { recursive: true });
    writeFileSync(join(dataDir, 'note.txt'), '12345');
    writeFileSync(join(declared, 'package.json'), '{"a":1}');
    const fs = createPluginCapabilities('p', {
      pluginDir,
      dataDir,
      readonlyAllow: [declared],
    }).fs();

    await expect(fs.size('note.txt')).resolves.toBe(5);
    await expect(fs.size(join(declared, 'package.json'))).resolves.toBe(7);
  });

  it('size 越界抛 AppError；目录、链接和读不到的路径也抛错，不返回 0', async () => {
    const root = mkdtempSync(join(tmpdir(), 'assistant-fs-size-deny-'));
    const pluginDir = join(root, 'plugin');
    const dataDir = join(root, 'data');
    const outside = join(root, 'outside');
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, 'secret.txt'), 'secret');
    mkdirSync(join(dataDir, 'sub'));
    symlinkSync(join(dataDir, 'sub'), join(dataDir, 'linked'), 'junction');
    const fs = createPluginCapabilities('p', { pluginDir, dataDir }).fs();

    await expect(fs.size('../outside/secret.txt')).rejects.toMatchObject({
      code: CAP_ERROR_FS_OUT_OF_SCOPE,
    });
    await expect(fs.size('sub')).rejects.toMatchObject({
      code: CAP_ERROR_FS_OUT_OF_SCOPE,
    });
    await expect(fs.size('linked')).rejects.toMatchObject({
      code: CAP_ERROR_FS_OUT_OF_SCOPE,
    });
    await expect(fs.size('missing.txt')).rejects.toThrow();
  });

  it('modifiedAt 给文件最后改动的时刻；只读白名单里的也能看，越界、目录和读不到的抛错', async () => {
    const root = mkdtempSync(join(tmpdir(), 'assistant-fs-mtime-'));
    const pluginDir = join(root, 'plugin');
    const dataDir = join(root, 'data');
    const declared = join(root, 'declared');
    const outside = join(root, 'outside');
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(declared, { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(dataDir, 'note.txt'), '12345');
    writeFileSync(join(declared, 'session.jsonl'), '{}');
    writeFileSync(join(outside, 'secret.txt'), 'secret');
    mkdirSync(join(dataDir, 'sub'));
    const when = new Date(2026, 10, 1, 8, 0).getTime();
    utimesSync(join(declared, 'session.jsonl'), when / 1000, when / 1000);
    const fs = createPluginCapabilities('p', {
      pluginDir,
      dataDir,
      readonlyAllow: [declared],
    }).fs();

    await expect(fs.modifiedAt('note.txt')).resolves.toBeGreaterThan(0);
    await expect(fs.modifiedAt(join(declared, 'session.jsonl'))).resolves.toBe(when);
    await expect(fs.modifiedAt('../outside/secret.txt')).rejects.toMatchObject({
      code: CAP_ERROR_FS_OUT_OF_SCOPE,
    });
    await expect(fs.modifiedAt('sub')).rejects.toMatchObject({
      code: CAP_ERROR_FS_OUT_OF_SCOPE,
    });
    await expect(fs.modifiedAt('missing.txt')).rejects.toThrow();
  });
});

const PNG_BYTES = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

describe('作用域文件接口：readBytes', () => {
  it('作用域内能读二进制，字节原样返回；读不到照样抛错', async () => {
    const root = mkdtempSync(join(tmpdir(), 'assistant-fs-bytes-'));
    const pluginDir = join(root, 'plugin');
    const dataDir = join(root, 'data');
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(join(dataDir, 'asset.png'), Buffer.from(PNG_BYTES));
    const fs = createPluginCapabilities('p', { pluginDir, dataDir }).fs();

    expect(Array.from(await fs.readBytes('asset.png'))).toEqual(PNG_BYTES);
    expect(Array.from(await fs.readBytes(fs.resolve('asset.png')))).toEqual(PNG_BYTES);
    await expect(fs.readBytes('missing.png')).rejects.toThrow();
  });

  it('越界与越界软链都拒，外部文件读不出来', async () => {
    const root = mkdtempSync(join(tmpdir(), 'assistant-fs-bytes-deny-'));
    const pluginDir = join(root, 'plugin');
    const dataDir = join(root, 'data');
    const outside = join(root, 'outside');
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, 'secret.bin'), Buffer.from([1, 2, 3]));
    symlinkSync(outside, join(dataDir, 'linked'), 'junction');
    const fs = createPluginCapabilities('p', { pluginDir, dataDir }).fs();

    await expect(fs.readBytes(join(outside, 'secret.bin'))).rejects.toMatchObject({
      code: CAP_ERROR_FS_OUT_OF_SCOPE,
    });
    await expect(fs.readBytes('../outside/secret.bin')).rejects.toMatchObject({
      code: CAP_ERROR_FS_OUT_OF_SCOPE,
    });
    // 链接本身在作用域内，真实路径在外面：不跟随。
    await expect(fs.readBytes('linked/secret.bin')).rejects.toMatchObject({
      code: CAP_ERROR_FS_OUT_OF_SCOPE,
    });
  });

  it('超过上限就拒：默认 64 MB，也能用 maxBytes 收窄', async () => {
    const root = mkdtempSync(join(tmpdir(), 'assistant-fs-bytes-limit-'));
    const pluginDir = join(root, 'plugin');
    const dataDir = join(root, 'data');
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(join(dataDir, 'ten.bin'), Buffer.alloc(10, 7));
    const fs = createPluginCapabilities('p', { pluginDir, dataDir }).fs();

    await expect(fs.readBytes('ten.bin', { maxBytes: 4 })).rejects.toMatchObject({
      code: CAP_ERROR_FS_OUT_OF_SCOPE,
    });
    expect(Array.from(await fs.readBytes('ten.bin', { maxBytes: 10 }))).toEqual(
      Array.from(Buffer.alloc(10, 7)),
    );
    expect(Array.from(await fs.readBytes('ten.bin'))).toHaveLength(10);
    expect(CAP_FS_READ_LIMIT_BYTES).toBe(64 * 1024 * 1024);
  });

  it('只读白名单里的也能读，但照样不能写、删、改名', async () => {
    const root = mkdtempSync(join(tmpdir(), 'assistant-fs-bytes-readonly-'));
    const pluginDir = join(root, 'plugin');
    const dataDir = join(root, 'data');
    const declared = join(root, 'declared');
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(declared, { recursive: true });
    writeFileSync(join(declared, 'icon.bin'), Buffer.from(PNG_BYTES));
    const fs = createPluginCapabilities('p', {
      pluginDir,
      dataDir,
      readonlyAllow: [declared],
    }).fs();

    expect(Array.from(await fs.readBytes(join(declared, 'icon.bin')))).toEqual(PNG_BYTES);
    await expect(fs.writeText(join(declared, 'new.bin'), 'x')).rejects.toMatchObject({
      code: CAP_ERROR_FS_OUT_OF_SCOPE,
    });
    await expect(fs.remove(join(declared, 'icon.bin'))).rejects.toMatchObject({
      code: CAP_ERROR_FS_OUT_OF_SCOPE,
    });
    await expect(fs.rename(join(declared, 'icon.bin'), 'stolen.bin')).rejects.toMatchObject({
      code: CAP_ERROR_FS_OUT_OF_SCOPE,
    });
    expect(existsSync(join(declared, 'icon.bin'))).toBe(true);
  });
});

describe('子进程宿主的 readBytes 与进程内同一套口径', () => {
  // 宿主进程没有单独的 fs 通道：探针在 apply 里读，读成功 start 就通过，被拒则 invoke 抛 AppError。
  function makeByteProbe(
    pluginId: string,
    body: string,
    files: Record<string, readonly number[]> = {},
  ) {
    const root = mkdtempSync(join(tmpdir(), `assistant-fs-bytes-host-${pluginId}-`));
    const pluginDir = join(root, 'plugin');
    const dataDir = join(root, 'data');
    mkdirSync(join(pluginDir, 'server'), { recursive: true });
    mkdirSync(dataDir, { recursive: true });
    for (const [name, bytes] of Object.entries(files)) {
      writeFileSync(join(dataDir, name), Buffer.from(bytes));
    }
    writeFileSync(
      join(pluginDir, 'package.json'),
      JSON.stringify({ name: pluginId, version: '0.0.0', private: true, type: 'module' }),
    );
    writeFileSync(join(pluginDir, 'server', 'index.mjs'), body);
    const host = createUtilityProcessHost({
      pluginId,
      pluginDir,
      serverEntry: join(pluginDir, 'server', 'index.mjs'),
      dataDir,
      inject: [],
      hostEntry,
    });
    spawnedHosts.push(host);
    const manifest: PluginManifestLike = {
      id: pluginId,
      server: 'server/index.mjs',
      requires: [],
      provides: [],
    };
    return { host, manifest };
  }

  it('能读作用域内的二进制，字节原样到插件手里', async () => {
    const { host, manifest } = makeByteProbe(
      'read-bytes-ok',
      `export default async function apply(ctx) {
  const bytes = await ctx.fs().readBytes('asset.png');
  const expected = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length !== expected.length) throw new Error('字节数不对：' + bytes.length);
  for (let index = 0; index < expected.length; index += 1) {
    if (bytes[index] !== expected[index]) throw new Error('第 ' + index + ' 个字节不对');
  }
}
`,
      { 'asset.png': PNG_BYTES },
    );

    await host.start(manifest);
    await expect(host.invoke('invoke', { channel: 'ping' })).resolves.toMatchObject({ ok: true });
    await host.dispose();
  });

  it('越界与超上限在子进程里同样被拒，AppError 带插件名', async () => {
    const denied = makeByteProbe(
      'read-bytes-deny',
      `export default async function apply(ctx) {
  await ctx.fs().readBytes('../outside/secret.bin');
}
`,
    );
    await denied.host.start(denied.manifest);
    await expectFailure(
      denied.host.invoke('invoke', { channel: 'ping' }),
      CAP_ERROR_FS_OUT_OF_SCOPE,
      'read-bytes-deny',
    );
    await denied.host.dispose();

    const limited = makeByteProbe(
      'read-bytes-limit',
      `export default async function apply(ctx) {
  await ctx.fs().readBytes('ten.bin', { maxBytes: 4 });
}
`,
      { 'ten.bin': [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] },
    );
    await limited.host.start(limited.manifest);
    await expectFailure(
      limited.host.invoke('invoke', { channel: 'ping' }),
      CAP_ERROR_FS_OUT_OF_SCOPE,
      'read-bytes-limit',
    );
    await limited.host.dispose();
  });
});
