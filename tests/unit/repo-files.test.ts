import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRepoFileReader, STAGED_ENV, type RepoFileReader } from './helpers/repo-files';

let dir: string;
let reader: RepoFileReader;
const savedEnv = process.env[STAGED_ENV];

const git = (...args: string[]): string =>
  execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' });

/** 用 reader 递归列 dir 下指定扩展名的文件，返回相对 dir 的正斜杠路径。 */
function collect(
  reader: RepoFileReader,
  dir: string,
  extensions: readonly string[],
  base = dir,
): string[] {
  const out: string[] = [];
  for (const entry of reader.listDirEntries(dir)) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collect(reader, full, extensions, base));
    } else if (entry.isFile() && extensions.some((ext) => entry.name.endsWith(ext))) {
      out.push(relative(base, full).split(sep).join('/'));
    }
  }
  return out;
}

const normalMode = (): void => {
  delete process.env[STAGED_ENV];
  reader.clearCache();
};
const stagedMode = (): void => {
  process.env[STAGED_ENV] = '1';
  reader.clearCache();
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'feng-repo-files-'));
  git('init', '-q');
  reader = createRepoFileReader(dir);
});

afterEach(() => {
  if (savedEnv === undefined) delete process.env[STAGED_ENV];
  else process.env[STAGED_ENV] = savedEnv;
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

describe('静态单测的仓库文件读取帮手', () => {
  it('没暂存的越界文件只在平时模式被扫到，暂存模式看不到', () => {
    // 前端会话还没提交、没暂存的越界测试文件：真实工作区里存在，快照里没有。
    const crossing = join(dir, 'plugins/canvas/client/ui/place-request.test.ts');
    mkdirSync(join(dir, 'plugins/canvas/client/ui'), { recursive: true });
    writeFileSync(crossing, "import { x } from '../../../../apps/ui/src/host';\n");

    normalMode();
    expect(collect(reader, join(dir, 'plugins'), ['.test.ts'])).toContain(
      'canvas/client/ui/place-request.test.ts',
    );

    stagedMode();
    expect(collect(reader, join(dir, 'plugins'), ['.test.ts'])).toEqual([]);
  });

  it('已暂存的新文件两种模式都扫到', () => {
    mkdirSync(join(dir, 'plugins/task-board/server'), { recursive: true });
    const kept = join(dir, 'plugins/task-board/server/index.mjs');
    writeFileSync(kept, 'export const ok = 1;\n');
    git('add', 'plugins/task-board/server/index.mjs');

    const expected = 'task-board/server/index.mjs';
    normalMode();
    expect(collect(reader, join(dir, 'plugins'), ['.mjs'])).toContain(expected);
    stagedMode();
    expect(collect(reader, join(dir, 'plugins'), ['.mjs'])).toContain(expected);
  });

  it('工作区改了但没暂存时，暂存模式读到的是暂存版本', () => {
    mkdirSync(join(dir, 'plugins/dispatch'), { recursive: true });
    const file = join(dir, 'plugins/dispatch/state.mjs');
    writeFileSync(file, 'export const version = 1;\n');
    git('add', 'plugins/dispatch/state.mjs');
    // 提交后工作区又改了，没暂存。
    writeFileSync(file, 'export const version = 2;\n');

    stagedMode();
    expect(reader.readRepoFile(file)).toBe('export const version = 1;\n');
    normalMode();
    expect(reader.readRepoFile(file)).toBe('export const version = 2;\n');
  });
});
