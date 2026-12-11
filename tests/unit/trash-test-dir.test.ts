/**
 * 送回收站的测试改道开关（FENG_TEST_TRASH_DIR，基座与插件宿主共用同一份口径）：
 * 设了绝对路径时文件/目录移进这个目录、原处没了、重名加后缀不覆盖，不碰系统回收站；
 * 没设、空串或相对路径时照旧调系统回收站（注入的假件只记路径，不真调 PowerShell）。
 * 两个实现都真跑：基座经 ctx.fs.trash，插件宿主经它导出的单测入口。
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CAP_ERROR_FS_TRASH_UNAVAILABLE,
  createPluginCapabilities,
  type TrashFn,
  trashToRecycleBin,
} from '../../apps/base/src/kernel/capabilities';
import { runTrashForTest } from '../../plugins/plugin-host/main';

const ENV_KEY = 'FENG_TEST_TRASH_DIR';

/** 模拟子进程起不来：execFile 的回调照样收到 error，错误码同 Node 的真实值。 */
const EXEC_ENOENT = Object.assign(new Error('spawn powershell.exe ENOENT'), { code: 'ENOENT' });

/** 起子进程走真的 execFile，只把「要跑哪条命令」抓住，不在单测里真开 PowerShell。 */
const powershell = vi.hoisted(() => ({
  calls: [] as { file: string; args: readonly string[] }[],
}));
vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  return {
    ...real,
    execFile: (
      file: string,
      args: readonly string[],
      _options: unknown,
      callback: (error: Error | null, stdout: string, stderr: string) => void,
    ) => {
      powershell.calls.push({ file, args: [...args] });
      callback(EXEC_ENOENT, '', '');
      return undefined;
    },
  };
});

/** 每个用例自己建一个临时根目录，收尾时整个删掉（测试自建的临时目录不进回收站）。 */
const roots: string[] = [];
const originalEnv = process.env[ENV_KEY];
function makeRoot(tag: string): string {
  const root = mkdtempSync(join(tmpdir(), `feng-trash-dir-${tag}-`));
  roots.push(root);
  return root;
}

beforeEach(() => {
  delete process.env[ENV_KEY];
  powershell.calls.length = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
  if (originalEnv === undefined) {
    delete process.env[ENV_KEY];
  } else {
    process.env[ENV_KEY] = originalEnv;
  }
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

describe('设了 FENG_TEST_TRASH_DIR：默认实现把文件或目录移进这个目录', () => {
  it('文件移过去、原处没了；重名加后缀，不覆盖先到的那份', async () => {
    const root = makeRoot('file');
    const trashDir = join(root, 'trash');
    const session = join(root, 'sessions', 's-1.jsonl');
    mkdirSync(dirname(session), { recursive: true });
    writeFileSync(session, '第一条会话\n');
    process.env[ENV_KEY] = trashDir;

    await trashToRecycleBin(session);
    expect(existsSync(session)).toBe(false);
    expect(readFileSync(join(trashDir, 's-1.jsonl'), 'utf8')).toBe('第一条会话\n');

    writeFileSync(session, '第二条会话\n');
    await trashToRecycleBin(session);
    expect(existsSync(session)).toBe(false);
    expect(readFileSync(join(trashDir, 's-1.jsonl'), 'utf8')).toBe('第一条会话\n');
    expect(readFileSync(join(trashDir, 's-1.jsonl.1'), 'utf8')).toBe('第二条会话\n');
    expect(readdirSync(trashDir).sort()).toEqual(['s-1.jsonl', 's-1.jsonl.1']);
    expect(powershell.calls).toEqual([]);
  });

  it('目录整份移过去，名字保留', async () => {
    const root = makeRoot('dir');
    const trashDir = join(root, 'trash');
    const conv = join(root, 'convs', 'c-9');
    mkdirSync(conv, { recursive: true });
    writeFileSync(join(conv, 'index.json'), '{"id":"c-9"}');
    process.env[ENV_KEY] = trashDir;

    await trashToRecycleBin(conv);
    expect(existsSync(conv)).toBe(false);
    expect(readFileSync(join(trashDir, 'c-9', 'index.json'), 'utf8')).toBe('{"id":"c-9"}');
  });

  it('基座作用域里的 ctx.fs.trash 也落到这个目录：文件出作用域、进测试目录', async () => {
    const root = makeRoot('cap');
    const dataDir = join(root, 'data');
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(join(dataDir, 'old.txt'), 'old');
    const trashDir = join(root, 'trash');
    process.env[ENV_KEY] = trashDir;
    const fs = createPluginCapabilities('p', { pluginDir: join(root, 'plugin'), dataDir }).fs();

    await fs.trash('old.txt');
    expect(existsSync(join(dataDir, 'old.txt'))).toBe(false);
    expect(readFileSync(join(trashDir, 'old.txt'), 'utf8')).toBe('old');
    expect(powershell.calls).toEqual([]);
  });

  it('插件宿主那份实现同样认开关：会话文件移进测试目录、原处没了', async () => {
    const root = makeRoot('host');
    const source = join(root, 'sessions', 's-2.jsonl');
    mkdirSync(dirname(source), { recursive: true });
    writeFileSync(source, '宿主会话\n');
    const trashDir = join(root, 'trash');
    process.env[ENV_KEY] = trashDir;

    await runTrashForTest(source);
    expect(existsSync(source)).toBe(false);
    expect(readFileSync(join(trashDir, 's-2.jsonl'), 'utf8')).toBe('宿主会话\n');
    expect(powershell.calls).toEqual([]);
  });
});

describe('没设、空串、相对路径：一律当没设，照旧交给系统回收站', () => {
  it('没设时插件 trash 把解析后的绝对路径交给注入的回收站实现，文件原地不动', async () => {
    const root = makeRoot('inject');
    const dataDir = join(root, 'data');
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(join(dataDir, 'keep.txt'), 'keep');
    const trashed: string[] = [];
    const trash: TrashFn = (path: string) => {
      trashed.push(path);
      return Promise.resolve();
    };
    const fs = createPluginCapabilities('p', {
      pluginDir: join(root, 'plugin'),
      dataDir,
      trash,
    }).fs();

    await fs.trash('keep.txt');
    expect(trashed).toEqual([resolve(dataDir, 'keep.txt')]);
    expect(readFileSync(join(dataDir, 'keep.txt'), 'utf8')).toBe('keep');
    expect(powershell.calls).toEqual([]);
  });

  it.each([
    ['没设', undefined],
    ['空串', ''],
    ['只有空白', '   '],
    ['相对路径', 'trash-dir'],
    ['带点的相对路径', '..\\trash'],
  ])('%s时默认实现照旧去调系统回收站，文件原样保留、不冒测试目录', async (_label, value) => {
    const root = makeRoot('unset');
    const keep = join(root, 'keep.txt');
    writeFileSync(keep, 'keep');
    if (value !== undefined) process.env[ENV_KEY] = value;
    const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');

    await expect(trashToRecycleBin(keep)).rejects.toMatchObject({
      code: CAP_ERROR_FS_TRASH_UNAVAILABLE,
    });
    platform.mockRestore();

    expect(powershell.calls).toHaveLength(1);
    expect(powershell.calls[0]!.file).toBe('powershell.exe');
    const script = powershell.calls[0]!.args.join(' ');
    expect(script).toContain('SendToRecycleBin');
    expect(script).toContain("DeleteFile('" + keep.replace(/'/g, "''") + "'");
    expect(readFileSync(keep, 'utf8')).toBe('keep');
    expect(readdirSync(root)).toEqual(['keep.txt']);
  });
});
