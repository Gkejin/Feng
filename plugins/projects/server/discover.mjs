/**
 * 找电脑上的项目仓库：读版本库配置拿远程地址、猜开源还是私人、在几个常放代码的文件夹里自动发现。
 * 全程只读：每个目录都经调用方给的只读作用域看，不写不删不搬，也不跑 git 命令。
 * 远程地址里带的用户名、口令、令牌一律去掉再交出去，界面、日志、清单里都不出现凭据。
 */
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { isInsideRoot, normalizeRoot, pathKey } from './paths.mjs';

/** 一次发现最多交回几个仓库：再多界面也看不过来。 */
export const MAX_DISCOVERED = 200;
/** 一次发现最多看多少个文件夹：整块磁盘也走得完，不卡住插件。 */
export const MAX_SCANNED_DIRS = 4000;
/** 从每个起点往下看几层：起点下面一层、再下面一层。 */
export const DEFAULT_DEPTH = 2;
/**
 * 一次发现最多翻多久：到点就交回已经找到的、标「没找完」。界面等回执最多 2 分钟，
 * 这里留足余量，文件夹再多、盘再慢也一定在界面放弃之前回话，不让人干等到「没有响应」。
 */
export const DISCOVER_BUDGET_MS = 45_000;

/** 不往里找的文件夹：依赖、构建产物、系统和程序目录、回收站。 */
const SKIP_NAMES = new Set(
  [
    'node_modules',
    'dist',
    'build',
    'out',
    'target',
    'vendor',
    'bower_components',
    '__pycache__',
    'venv',
    'appdata',
    'application data',
    'library',
    'windows',
    'program files',
    'program files (x86)',
    'programdata',
    'system volume information',
    'recovery',
    'perflogs',
    'msocache',
    'intel',
    'nvidia',
  ].map((name) => name.toLowerCase()),
);

/** 看名字就知道是许可证文件：有它多半是开源项目。 */
const LICENSE_NAMES = ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'LICENCE', 'LICENCE.md', 'COPYING'];

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 这一层名字要不要跳过：隐藏的（. 开头）、系统的（$ 开头）、上面那张表里的。 */
export function skippedName(name) {
  if (typeof name !== 'string' || name === '') return true;
  if (name.startsWith('.') || name.startsWith('$') || name.startsWith('~')) return true;
  return SKIP_NAMES.has(name.toLowerCase());
}

/**
 * 去掉远程地址里的凭据：`https://用户:令牌@主机/路径` 只留 `https://主机/路径`；
 * `git@主机:路径` 这种 SSH 写法的 git@ 是固定用户名，不是口令，原样留着。
 * 查询串和 # 后面的一并去掉（有人把令牌放在那里）。认不出来的回 null。
 */
export function sanitizeRemoteUrl(raw) {
  if (typeof raw !== 'string') return null;
  const url = raw.trim();
  if (url === '' || url.length > 2048 || /\s/u.test(url)) return null;
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//u.exec(url);
  if (scheme !== null) {
    const rest = url.slice(scheme[0].length).replace(/[?#].*$/u, '');
    const cut = rest.indexOf('/');
    const authority = cut < 0 ? rest : rest.slice(0, cut);
    const path = cut < 0 ? '' : rest.slice(cut);
    const host = authority.includes('@')
      ? authority.slice(authority.lastIndexOf('@') + 1)
      : authority;
    const name = (scheme[1] ?? '').toLowerCase();
    if (host === '' && name !== 'file') return null;
    return `${name}://${host}${path}`;
  }
  if (/^[^/@\s]+@[^/:\s]+:\S+$/u.test(url)) return url;
  // 本机路径当远程（D:/仓库/x.git、/srv/x.git、../x.git）：照写，不含凭据。
  if (isAbsolute(url) || /^[A-Za-z]:[\\/]/u.test(url) || url.startsWith('.')) return url;
  return null;
}

/**
 * 从版本库配置的正文里取远程地址：先认 origin，没有 origin 取第一个远程。
 * 认的是 `[remote "名字"]` 段里的 `url = …`。
 */
export function remoteUrlFromConfig(text) {
  if (typeof text !== 'string' || text === '') return null;
  let section = null;
  const urls = [];
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#') || line.startsWith(';')) continue;
    const head = /^\[\s*remote\s+"([^"]*)"\s*\]$/u.exec(line);
    if (head !== null) {
      section = head[1] ?? '';
      continue;
    }
    if (line.startsWith('[')) {
      section = null;
      continue;
    }
    if (section === null) continue;
    const pair = /^url\s*=\s*(.*)$/iu.exec(line);
    if (pair === null) continue;
    const value = (pair[1] ?? '').replace(/^"(.*)"$/u, '$1').trim();
    if (value !== '') urls.push({ name: section, url: value });
  }
  const picked = urls.find((item) => item.name === 'origin') ?? urls[0];
  return picked === undefined ? null : sanitizeRemoteUrl(picked.url);
}

/**
 * `.git` 是文件时（工作副本、子模块）里面写着 `gitdir: 路径`：回真正的版本库目录。
 * 相对路径按项目根算。读不出来回 null。
 */
export function gitdirFromPointer(text, root) {
  if (typeof text !== 'string') return null;
  const match = /^gitdir:\s*(.+)$/mu.exec(text);
  if (match === null) return null;
  const target = (match[1] ?? '').trim();
  if (target === '') return null;
  return isAbsolute(target) || /^[A-Za-z]:[\\/]/u.test(target)
    ? resolve(target)
    : resolve(root, target);
}

/** 版本库目录是工作副本的（…/.git/worktrees/名字）：回主仓的 .git 目录，配置在那里。 */
function commonGitDirOf(gitdir) {
  const unified = gitdir.replaceAll('\\', '/');
  const match = /^(.*)\/worktrees\/[^/]+\/?$/u.exec(unified);
  return match === null ? null : resolve(match[1] ?? '');
}

/**
 * 看一个文件夹是不是版本库、远程在哪：
 * - kind：'repo' 普通仓库；'worktree' 别的仓库的工作副本；'submodule' 子模块；'none' 不是仓库。
 * - remoteUrl：去掉凭据后的远程地址，没有就是 null。
 * fsFor(路径) 给能只读那个路径的作用域。
 */
export async function readGitInfo(fsFor, root) {
  const dotGit = join(root, '.git');
  const fs = fsFor(root);
  const exists = await fs.exists(dotGit).catch(() => false);
  if (!exists) return { kind: 'none', remoteUrl: null };
  const isDir = await fs.list(dotGit).then(
    () => true,
    () => false,
  );
  let configFile = join(dotGit, 'config');
  let kind = 'repo';
  if (!isDir) {
    const pointer = await fs.readText(dotGit).then(
      (text) => gitdirFromPointer(text, root),
      () => null,
    );
    if (pointer === null) return { kind: 'repo', remoteUrl: null };
    const common = commonGitDirOf(pointer);
    if (common !== null) {
      kind = 'worktree';
      configFile = join(common, 'config');
    } else {
      kind = pointer.replaceAll('\\', '/').includes('/modules/') ? 'submodule' : 'repo';
      configFile = join(pointer, 'config');
    }
  }
  try {
    const configFs = fsFor(configFile);
    if (!(await configFs.exists(configFile))) return { kind, remoteUrl: null };
    return { kind, remoteUrl: remoteUrlFromConfig(await configFs.readText(configFile)) };
  } catch {
    return { kind, remoteUrl: null };
  }
}

/** 根目录有没有许可证文件。 */
export async function hasLicenseFile(fs, root) {
  for (const name of LICENSE_NAMES) {
    try {
      if (await fs.exists(join(root, name))) return true;
    } catch {
      // 读不到当没有。
    }
  }
  return false;
}

/**
 * 猜开源还是私人：只是给界面预选的建议，登记时用户自己点定。
 * 没有远程 → 私人（只在这台电脑上）；有许可证文件 → 开源；其余 → 私人。
 * 不连网查远程仓库公开与否（插件不联网，也不经手登录）；reason 写明依据，界面照字显示，让用户核对。
 */
export function guessVisibility({ remoteUrl, hasLicense }) {
  if (remoteUrl === null || remoteUrl === undefined || remoteUrl === '') {
    return { visibility: 'private', reason: 'no-remote' };
  }
  if (hasLicense === true) return { visibility: 'open-source', reason: 'license' };
  return { visibility: 'private', reason: 'no-license' };
}

/** 猜测依据的人话，界面和派活提示直接用。 */
export const VISIBILITY_REASON_TEXT = Object.freeze({
  'no-remote': '没有远程仓库，只在这台电脑上',
  license: '根目录有许可证文件，像是开源项目',
  'no-license': '有远程仓库但没有许可证文件，先按私人算',
});

/**
 * 自动发现时从哪些文件夹往下找：
 * 1. 已登记项目的上一层（同一个地方多半还放着别的项目）；
 * 2. 风数据文件夹的上一层和再上一层（开发时是风自己的源码仓库和它旁边的项目，便携版是风的文件夹旁边）；
 * 3. 家目录和几个常放代码的位置（Visual Studio、GitHub Desktop 的默认位置等）。
 * 去重、只留存在的绝对路径由调用方再判。
 */
export function discoveryRoots({
  registeredRoots = [],
  dataRoot = null,
  home = homedir(),
  extra = [],
} = {}) {
  const roots = [];
  const push = (value) => {
    const normalized = normalizeRoot(value);
    if (normalized === null) return;
    if (roots.some((item) => pathKey(item.path) === pathKey(normalized))) return;
    roots.push({ path: normalized, depth: DEFAULT_DEPTH });
  };
  for (const value of extra) push(value);
  for (const root of registeredRoots) push(dirname(root));
  if (typeof dataRoot === 'string' && dataRoot !== '') {
    push(dirname(dataRoot));
    push(dirname(dirname(dataRoot)));
  }
  if (typeof home === 'string' && home !== '') {
    push(home);
    for (const sub of [
      ['source', 'repos'],
      ['Documents', 'GitHub'],
      ['Documents', 'Projects'],
      ['Projects'],
      ['projects'],
      ['code'],
      ['Code'],
      ['dev'],
      ['repos'],
      ['src'],
      ['workspace'],
      ['Desktop'],
    ]) {
      push(join(home, ...sub));
    }
  }
  return roots;
}

/**
 * 在起点下面找版本库。找到一个就不再往它里面找（不收子模块和嵌套仓库）。
 * - fsFor(路径)：只读作用域。
 * - roots：[{ path, depth }]。
 * - skipRoots：不进去的目录（风自己的数据文件夹）。
 * - shouldStop：插件关了就停。
 * - outOfTime：翻的时间到了就停，和看满上限一样标 truncated。
 * 回 { repos: [{ path, kind, remoteUrl }], scanned, truncated }；工作副本和子模块不算项目，不交回。
 */
export async function scanForRepos(
  fsFor,
  roots,
  { skipRoots = [], shouldStop = () => false, outOfTime = () => false } = {},
) {
  const repos = [];
  // 记每个文件夹看过时还能往下几层：后一个起点能往下更深时要再看一遍（家目录先按两层看过 code，
  // 以 code 为起点时还得往下找），不然先扫的起点会把后面的挡住。
  const seen = new Map();
  const repoKeys = new Set();
  let scanned = 0;
  let truncated = false;
  for (const start of roots) {
    if (shouldStop()) break;
    const queue = [{ dir: start.path, depth: 0 }];
    while (queue.length > 0) {
      if (shouldStop()) return { repos, scanned, truncated };
      const current = queue.shift();
      if (current === undefined) break;
      const key = pathKey(current.dir);
      const remaining = start.depth - current.depth;
      const before = seen.get(key);
      if (before !== undefined && before >= remaining) continue;
      seen.set(key, remaining);
      if (skipRoots.some((skip) => isInsideRoot(skip, current.dir))) continue;
      if (scanned >= MAX_SCANNED_DIRS || repos.length >= MAX_DISCOVERED || outOfTime()) {
        truncated = true;
        return { repos, scanned, truncated };
      }
      scanned += 1;
      // 起点自己也可能就是仓库（开发时风数据文件夹的上一层就是风的源码）。
      const info = await readGitInfo(fsFor, current.dir);
      if (info.kind !== 'none') {
        if (info.kind === 'repo' && !repoKeys.has(key)) {
          repoKeys.add(key);
          repos.push({ path: current.dir, ...info });
        }
        continue;
      }
      if (current.depth >= start.depth) continue;
      let names;
      try {
        names = await fsFor(current.dir).list(current.dir);
      } catch {
        continue;
      }
      names.sort();
      for (const name of names) {
        // 一个文件夹里东西特别多时，挨个看是不是文件夹也要时间：到点就不再往队里加。
        if (outOfTime()) break;
        if (skippedName(name)) continue;
        const child = join(current.dir, name);
        // 文件和链接不进；能列出内容、真实路径就在这里的才算文件夹。
        if (!(await isPlainDirectory(fsFor(child), child))) continue;
        queue.push({ dir: child, depth: current.depth + 1 });
      }
    }
  }
  return { repos, scanned, truncated };
}

async function isPlainDirectory(fs, path) {
  try {
    if (typeof fs.realpath === 'function') {
      const real = await fs.realpath(path);
      const parentReal = await fs.realpath(dirname(path)).catch(() => dirname(path));
      if (pathKey(real) !== pathKey(join(parentReal, basename(path)))) return false;
    }
    await fs.list(path);
    return true;
  } catch {
    return false;
  }
}

/** 发现结果按名字排、整理成交给界面的样子。 */
export function shapeDiscovered(items) {
  return items
    .filter((item) => isRecord(item) && typeof item.path === 'string')
    .sort(
      (left, right) =>
        left.name.localeCompare(right.name, 'zh-CN') || left.path.localeCompare(right.path),
    );
}
