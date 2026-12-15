import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 四份静态单测（导入边界、插件依赖、插件边界、外壳放行）共用的仓库文件读取帮手。
 *
 * 平时手动跑、验收跑：和以前一样直接读工作区。
 * 提交钩子跑时带 FENG_LINT_STAGED_SNAPSHOT=1：文件列表用 git ls-files 取（已跟踪 + 已暂存的
 * 新文件），内容用一次 git cat-file --batch 读暂存区版本。别的会话没暂存、没提交的文件既不进
 * 列表也读不到，挡不住别人的提交（t1956：前端会话没提交的 place-request.test.ts 越界导入）。
 *
 * 提交钩子 2026-12-15 起不再跑这四份（挪到合并前检查 scripts/merge-check.mjs，查分支检出的工作区，
 * 不设这个变量）；变量和开关留着给 scripts/affected-checks.mjs 的 lintStagedSnapshotEnv 用。
 * 手动跑 vitest 时没有这个变量，四份单测照旧扫工作区。切换只认这一个环境变量。
 */
export const STAGED_ENV = 'FENG_LINT_STAGED_SNAPSHOT';

export interface RepoDirEntry {
  readonly name: string;
  isDirectory(): boolean;
  isFile(): boolean;
}

export interface RepoFileReader {
  /** 等价于 readdirSync(dir, { withFileTypes: true })，但暂存模式只列快照里的文件。 */
  listDirEntries(dir: string): RepoDirEntry[];
  /** 等价于 readFileSync(file, 'utf8')，但暂存模式读快照里的暂存版本。 */
  readRepoFile(file: string): string;
  /** 等价于 existsSync(dir)，暂存模式看快照里有没有这个目录下的文件。 */
  dirExists(dir: string): boolean;
  /** 测试切换模式或改文件后调，重新取快照。 */
  clearCache(): void;
}

const toPosix = (value: string): string => value.split(sep).join('/');

/** 建一个绑定到 root 的读取器；仓库里的单测用默认的 repoFiles，测试用临时仓库建自己的。 */
export function createRepoFileReader(root: string): RepoFileReader {
  let cache: Map<string, string> | null | undefined;

  function staged(): Map<string, string> | null {
    if (cache !== undefined) return cache;
    if (process.env[STAGED_ENV] !== '1') {
      cache = null;
      return null;
    }
    // git ls-files 列已跟踪 + 已暂存的新文件（-z 防文件名里的空格/特殊字符）。
    const listed = execFileSync('git', ['-C', root, 'ls-files', '-z'], {
      maxBuffer: 256 * 1024 * 1024,
    }) as Buffer;
    const paths = listed
      .toString('utf8')
      .split('\0')
      .filter((p) => p.length > 0);
    const map = new Map<string, string>();
    if (paths.length > 0) {
      // :path 读的是 index 里的暂存版本；一次 cat-file --batch 读完，不逐文件起 git。
      const requests = paths.map((p) => ':' + p).join('\n') + '\n';
      const out = execFileSync('git', ['-C', root, 'cat-file', '--batch'], {
        input: Buffer.from(requests, 'utf8'),
        maxBuffer: 256 * 1024 * 1024,
      }) as Buffer;
      let pos = 0;
      for (const p of paths) {
        const newline = out.indexOf(0x0a, pos);
        if (newline < 0) break;
        const header = out.subarray(pos, newline).toString('utf8');
        pos = newline + 1;
        // header 形如 "<sha> blob <size>"；路径不存在时是 "<input> missing"，跳过。
        const size = Number(header.split(' ').at(-1));
        if (!Number.isFinite(size)) continue;
        map.set(p, out.subarray(pos, pos + size).toString('utf8'));
        pos += size + 1; // 跳过内容后 cat-file 补的换行。
      }
    }
    cache = map;
    return map;
  }

  function relOf(file: string): string {
    return toPosix(relative(root, resolve(file)));
  }

  return {
    listDirEntries(dir: string): RepoDirEntry[] {
      const snap = staged();
      if (snap === null) return readdirSync(dir, { withFileTypes: true });
      const prefix = relOf(dir);
      const dirPrefix = prefix === '' || prefix === '.' ? '' : prefix + '/';
      const entries = new Map<string, { dir: boolean; file: boolean }>();
      for (const key of snap.keys()) {
        if (!key.startsWith(dirPrefix)) continue;
        const rest = key.slice(dirPrefix.length);
        if (rest.length === 0) continue;
        const slash = rest.indexOf('/');
        const name = slash < 0 ? rest : rest.slice(0, slash);
        const entry = entries.get(name) ?? { dir: false, file: false };
        if (slash < 0) entry.file = true;
        else entry.dir = true;
        entries.set(name, entry);
      }
      return [...entries].map(([name, kind]) => ({
        name,
        isDirectory: () => kind.dir,
        isFile: () => kind.file,
      }));
    },
    readRepoFile(file: string): string {
      const snap = staged();
      if (snap === null) return readFileSync(file, 'utf8');
      const key = relOf(file);
      const content = snap.get(key);
      if (content === undefined) {
        throw new Error(STAGED_ENV + ': 暂存快照里没有文件 ' + key);
      }
      return content;
    },
    dirExists(dir: string): boolean {
      const snap = staged();
      if (snap === null) return existsSync(dir);
      const prefix = relOf(dir);
      const dirPrefix = prefix === '' || prefix === '.' ? '' : prefix + '/';
      for (const key of snap.keys()) {
        if (key.startsWith(dirPrefix)) return true;
      }
      return false;
    },
    clearCache(): void {
      cache = undefined;
    },
  };
}

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
export const repoFiles = createRepoFileReader(repoRoot);
export const listDirEntries = (dir: string): RepoDirEntry[] => repoFiles.listDirEntries(dir);
export const readRepoFile = (file: string): string => repoFiles.readRepoFile(file);
export const dirExists = (dir: string): boolean => repoFiles.dirExists(dir);
