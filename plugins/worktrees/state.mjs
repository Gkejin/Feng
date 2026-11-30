import process from 'node:process';
import { normalizePath } from './paths.mjs';

let stateDeps = null;

/** 对账用的 exists 也必须由插件入口注入的受控 ctx.fs 提供。 */
export function configureStateDeps(deps = {}) {
  const exists = deps.exists;
  if (exists === null || typeof exists !== 'function') {
    throw new Error('状态对账缺少受控 exists 接口');
  }
  stateDeps = { exists };
}

function requireExists() {
  if (stateDeps === null) {
    throw new Error('状态对账尚未注入受控 exists 接口');
  }
  return stateDeps.exists;
}

/** 把表里的记录和 `git worktree list --porcelain` 对上，磁盘已无或登记失效的标 missing。 */
export function reconcileRecords(
  records,
  gitWorktrees,
  caseInsensitive = process.platform === 'win32',
  exists = requireExists(),
) {
  const registered = new Map();
  for (const worktree of gitWorktrees) {
    registered.set(
      normalizePath(worktree.path, process.cwd(), caseInsensitive),
      !worktree.prunable,
    );
  }
  return records.map((record) => {
    // 决策中、已合并、已弃用是业务结论，磁盘对账不能把它们改回 missing。
    if (
      record.status === 'needs_decision' ||
      record.status === 'merged' ||
      record.status === 'discarded'
    ) {
      return { ...record };
    }
    const key = normalizePath(record.worktreePath, process.cwd(), caseInsensitive);
    const active = registered.get(key) === true && exists(record.worktreePath);
    return { ...record, status: active ? 'active' : 'missing' };
  });
}

export function formatErrors(errors) {
  return errors.map((error) => `${error.step}: ${error.message}`).join('\n');
}
