/** 写范围判定：路径归一、两份写范围判撞、改动文件判出范围，以及共享目录这类写范围校验。 */

/** 路径统一成正斜杠、去掉开头的 ./ 和结尾的 /、Windows 上不分大小写；空串表示整个仓库。 */
export function normalizeScopePath(path) {
  return String(path)
    .replaceAll('\\', '/')
    .replace(/^\.\/+/u, '')
    .replace(/\/+$/u, '')
    .toLowerCase();
}

/**
 * 整段写这些共享目录会把不相关的活串成一条队（12-04 七个空位只跑一件），必须写到具体文件。
 * 只拦非 container、非 readOnly、非 fromDispatch 的件；老存档 edit 没改范围时照常放过。
 */
const SHARED_SCOPE_DIRS = new Set(['tests', 'tests/unit', 'docs', 'docs/代码结构']);

/**
 * 测过账本这两份由 scripts/e2e-ledger.mjs 按套件分条写，端到端一次只跑一套：
 * 几件端到端卡同时列它们也不会互相盖掉，所以两边写的都是账本本身时不算撞。
 * 一边写的是整个 docs/测试状态 目录（或整个仓库）的照旧算撞；出范围判定不跳，没列却改了账本的照样算超出范围。
 */
const LEDGER_FILES = new Set(['docs/测试状态/账本.json', 'docs/测试状态/测试状态.md']);

/** 把一条写范围归成仓库相对路径：绝对路径落在 repoPath 下就削掉前缀，其余照 normalizeScopePath。 */
function toRepoRelativeScope(entry, root) {
  const path = normalizeScopePath(entry);
  if (root !== '' && (path === root || path.startsWith(`${root}/`))) {
    return path === root ? '' : path.slice(root.length + 1);
  }
  return path;
}

/** 把写范围条目归成仓库相对路径并查是不是整段共享目录，是就返回那条原文。 */
export function sharedScopeHit(writeScope, repoPath) {
  const root = normalizeScopePath(repoPath ?? '');
  for (const entry of writeScope ?? []) {
    if (SHARED_SCOPE_DIRS.has(toRepoRelativeScope(entry, root))) return entry;
  }
  return null;
}

/** 一条路径在不在一条写范围里：范围是空串或 * 表示整个仓库。 */
export function within(path, scope) {
  return scope === '' || scope === '*' || path === scope || path.startsWith(`${scope}/`);
}

/** 两份写范围有没有交集：同一个仓库里，一方是另一方本身或上级目录就算撞。 */
export function scopesOverlap(a, b) {
  const root = normalizeScopePath(a.repoPath ?? '');
  if (root !== normalizeScopePath(b.repoPath ?? '')) return false;
  const left = (a.writeScope ?? []).map((entry) => toRepoRelativeScope(entry, root));
  const right = (b.writeScope ?? []).map((entry) => toRepoRelativeScope(entry, root));
  const onlyLedgers = (x, y) => LEDGER_FILES.has(x) && LEDGER_FILES.has(y);
  return left.some((x) => right.some((y) => !onlyLedgers(x, y) && (within(x, y) || within(y, x))));
}

/** 写范围里的 x.mjs 也盖住同目录同名的 x.d.mts/x.d.ts：派满风交回核对就是这么放行的。 */
function declaredTypesOf(entry) {
  const match = /^(.+)(\.mjs|\.js|\.cjs|\.ts|\.tsx|\.jsx)$/u.exec(entry);
  return match === null ? [] : [match[1] + '.d.mts', match[1] + '.d.ts'];
}

/** 改了的文件里，哪些不在写范围内。 */
export function outOfScope(task, changedFiles) {
  const scope = (task.writeScope ?? [])
    .map(normalizeScopePath)
    .flatMap((entry) => [entry, ...declaredTypesOf(entry)]);
  return changedFiles.filter(
    (file) => !scope.some((entry) => within(normalizeScopePath(file), entry)),
  );
}
