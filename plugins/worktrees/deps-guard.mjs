/**
 * 主仓依赖防护：副本的 node_modules 是链到主仓的目录联接，成员在副本里装依赖时 pnpm 会照副本的
 * 位置改写主仓里的依赖链接（顶层和 @scope 下的包），副本一删主仓就断。收副本、删副本前先查一遍：
 * 解析进本副本的链接改回主仓同名路径；删目录前只拆副本里的链接本身，绝不沿链接删进主仓。
 *
 * 只经调用方给的受控文件接口（list / exists / realpath / remove / linkDirectory），不直接碰磁盘。
 */
import process from 'node:process';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

/** Windows 上路径大小写不敏感、分隔符两种都认；比较前统一口径。 */
function pathKey(path, caseInsensitive) {
  const normalized = resolve(String(path)).replace(/[\\/]+/g, sep);
  return caseInsensitive ? normalized.toLowerCase() : normalized;
}

/** child 是否就是 root 或在 root 里面；按字面比，调用方传进来的都已是真实路径。 */
export function isInsideDirectory(root, child, caseInsensitive = process.platform === 'win32') {
  const rootKey = pathKey(root, caseInsensitive);
  const childKey = pathKey(child, caseInsensitive);
  if (rootKey === childKey) {
    return true;
  }
  const rel = relative(rootKey, childKey);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

async function realpathOrNull(fs, path) {
  try {
    return await fs.realpath(path);
  } catch {
    return null;
  }
}

async function listOrNull(fs, path) {
  try {
    return await fs.list(path);
  } catch {
    return null;
  }
}

/** 一个 node_modules 下要查的条目：顶层包，以及 @scope 目录下的每个包。 */
async function dependencyEntries(fs, modulesDir) {
  const names = await listOrNull(fs, modulesDir);
  if (names === null) {
    return [];
  }
  const entries = [];
  for (const name of names) {
    if (name.startsWith('.')) {
      // .pnpm / .bin / .modules.yaml 这类是 pnpm 自己的仓储，不是包链接。
      continue;
    }
    const path = join(modulesDir, name);
    entries.push({ name, path });
    if (name.startsWith('@')) {
      for (const child of (await listOrNull(fs, path)) ?? []) {
        entries.push({ name: `${name}/${child}`, path: join(path, child) });
      }
    }
  }
  return entries;
}

/**
 * 找出主仓根和各包 node_modules 里解析进这份副本的链接。
 * directories 是登记了 package.json 的目录（根记成 ''）；fs 要能读主仓（只读）和副本。
 */
export async function findHijackedDependencyLinks(options) {
  const { fs, repoPath, worktreePath } = options;
  const caseInsensitive = options.caseInsensitive ?? process.platform === 'win32';
  const realWorktree = await realpathOrNull(fs, worktreePath);
  if (realWorktree === null) {
    return [];
  }
  const hijacked = [];
  for (const directory of options.directories ?? ['']) {
    const modulesDir = join(repoPath, directory, 'node_modules');
    if (!(await fs.exists(modulesDir).catch(() => false))) {
      continue;
    }
    // 包目录自己的 node_modules 整个被改成指向副本：顶层那条就是要改回的链接。
    const realModules = await realpathOrNull(fs, modulesDir);
    if (realModules !== null && isInsideDirectory(realWorktree, realModules, caseInsensitive)) {
      hijacked.push({
        directory,
        name: '',
        path: modulesDir,
        relativeTarget: relative(realWorktree, realModules),
      });
      continue;
    }
    for (const entry of await dependencyEntries(fs, modulesDir)) {
      const real = await realpathOrNull(fs, entry.path);
      if (real === null || !isInsideDirectory(realWorktree, real, caseInsensitive)) {
        continue;
      }
      hijacked.push({
        directory,
        name: entry.name,
        path: entry.path,
        relativeTarget: relative(realWorktree, real),
      });
    }
  }
  return hijacked;
}

/**
 * 把解析进副本的主仓依赖链接改回主仓同名路径：副本里 X 换成主仓里的 X。
 * 主仓只读，改链接借副本自己那条依赖联接（副本/<目录>/node_modules → 主仓/<目录>/node_modules）落到主仓；
 * 先核对那条联接确实指着主仓同一个 node_modules，主仓同名路径确实在、且不在副本里，才拆旧链建新链。
 * 包目录整个 node_modules 被改写的、以及条目不是目录的，没法安全改回，留给调用方报出来。
 */
export async function repairHijackedDependencyLinks(options) {
  const { fs, repoPath, worktreePath, hijacked } = options;
  const caseInsensitive = options.caseInsensitive ?? process.platform === 'win32';
  const repaired = [];
  const failed = [];
  const realWorktree = await realpathOrNull(fs, worktreePath);
  for (const item of hijacked) {
    const label = item.name === '' ? join(item.directory, 'node_modules') : item.name;
    const fail = (reason) => {
      failed.push({ ...item, reason: `${label}：${reason}` });
    };
    if (item.name === '') {
      fail('整个 node_modules 被改成指向工作副本，没法只改一条链接，需要在原项目里重装依赖');
      continue;
    }
    const mainTarget = join(repoPath, item.relativeTarget);
    const realMainTarget = await realpathOrNull(fs, mainTarget);
    if (realMainTarget === null) {
      fail(`原项目里没有同名路径 ${item.relativeTarget}，没改`);
      continue;
    }
    if (realWorktree !== null && isInsideDirectory(realWorktree, realMainTarget, caseInsensitive)) {
      fail(`原项目里的同名路径 ${item.relativeTarget} 也指着工作副本，没改`);
      continue;
    }
    const viaWorktreeModules = join(worktreePath, item.directory, 'node_modules');
    const realViaModules = await realpathOrNull(fs, viaWorktreeModules);
    const realMainModules = await realpathOrNull(
      fs,
      join(repoPath, item.directory, 'node_modules'),
    );
    if (
      realViaModules === null ||
      realMainModules === null ||
      pathKey(realViaModules, caseInsensitive) !== pathKey(realMainModules, caseInsensitive)
    ) {
      fail('工作副本里的依赖联接已不指着原项目的 node_modules，没改');
      continue;
    }
    const linkPath = join(viaWorktreeModules, ...item.name.split('/'));
    try {
      // 只拆链接本身：不递归，碰到真目录会直接报错而不是删内容。
      await fs.remove(linkPath, { recursive: false, force: false });
      await fs.linkDirectory(linkPath, mainTarget);
    } catch (error) {
      fail(`改回原项目同名路径失败（${messageOf(error)}）`);
      continue;
    }
    const after = await realpathOrNull(fs, item.path);
    if (
      after === null ||
      pathKey(after, caseInsensitive) !== pathKey(realMainTarget, caseInsensitive)
    ) {
      fail('改完再查仍没指回原项目');
      continue;
    }
    repaired.push({ ...item, target: mainTarget });
  }
  return { repaired, failed };
}

/**
 * 删副本目录前先只拆掉副本里所有符号链接和目录联接本身，链接后面的内容（主仓依赖等）一概不进。
 * 判链接：条目的真实路径不等于「父目录真实路径 + 条目名」，或真实路径解不出来（断链、指到作用域外）。
 * 拆不掉的返回在 errors 里，调用方据此不删目录。
 */
export async function unlinkWorktreeLinks(options) {
  const { fs, worktreePath } = options;
  const caseInsensitive = options.caseInsensitive ?? process.platform === 'win32';
  const unlinked = [];
  const errors = [];
  const realRoot = await realpathOrNull(fs, worktreePath);
  if (realRoot === null) {
    return { unlinked, errors };
  }
  const pending = [{ path: worktreePath, real: realRoot }];
  while (pending.length > 0) {
    const current = pending.pop();
    const names = await listOrNull(fs, current.path);
    if (names === null) {
      continue;
    }
    for (const name of names) {
      const path = join(current.path, name);
      const expected = join(current.real, name);
      const real = await realpathOrNull(fs, path);
      if (real !== null && pathKey(real, caseInsensitive) === pathKey(expected, caseInsensitive)) {
        // 不是链接：是目录就往下找，是文件 list 会失败、跳过。
        pending.push({ path, real });
        continue;
      }
      try {
        await fs.remove(path, { recursive: false, force: true });
        unlinked.push(path);
      } catch (error) {
        errors.push(`${path} 的链接拆不掉：${messageOf(error)}`);
      }
    }
  }
  return { unlinked, errors };
}

/**
 * 删副本前的整套防护：先把主仓里被改指向副本的依赖链接改回来，再拆副本里的链接。
 * 主仓还有改不回来的链接时不拆、不删，交回 blocked，免得删完主仓编译断掉。
 */
export async function prepareWorktreeRemoval(options) {
  const { fs, repoPath, worktreePath } = options;
  const result = { repaired: [], failed: [], unlinked: [], errors: [], blocked: false };
  if (!(await fs.exists(worktreePath).catch(() => false))) {
    return result;
  }
  if (typeof repoPath === 'string' && repoPath !== '') {
    const hijacked = await findHijackedDependencyLinks({
      fs,
      repoPath,
      worktreePath,
      directories: options.directories,
      caseInsensitive: options.caseInsensitive,
    });
    if (hijacked.length > 0) {
      const repair = await repairHijackedDependencyLinks({
        fs,
        repoPath,
        worktreePath,
        hijacked,
        caseInsensitive: options.caseInsensitive,
      });
      result.repaired = repair.repaired;
      result.failed = repair.failed;
      if (repair.failed.length > 0) {
        result.blocked = true;
        result.errors = repair.failed.map(
          (item) => `原项目的依赖链接还指着这份工作副本，删了会断，先不删：${item.reason}`,
        );
        return result;
      }
    }
  }
  const unlink = await unlinkWorktreeLinks({
    fs,
    worktreePath,
    caseInsensitive: options.caseInsensitive,
  });
  result.unlinked = unlink.unlinked;
  if (unlink.errors.length > 0) {
    result.blocked = true;
    result.errors = unlink.errors;
  }
  return result;
}

/** 给日志和任务提醒的一句话：改回了哪些依赖链接。 */
export function formatRepairNotice(repaired) {
  if (repaired.length === 0) {
    return '';
  }
  const names = repaired.slice(0, 5).map((item) => item.name);
  const more = repaired.length > names.length ? ` 等 ${repaired.length} 条` : '';
  return `原项目有 ${repaired.length} 条依赖链接被改成指向工作副本，已改回原项目同名路径：${names.join('、')}${more}`;
}
