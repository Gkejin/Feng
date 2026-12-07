/**
 * M7 统一危险动作闸门规则表：白名单 + 删除硬清单（一律改走回收站）+ 文件 denylist + 外发闸门。
 * 纯函数，不执行任何命令、不读用户目录；e2e 用 M5 假成员的事件串驱动。
 */

export const GUARD_CATEGORIES = Object.freeze(['delete', 'push', 'config', 'denylist', 'outbound']);

// 删除、推送只认命令位置（行首或 ; && || | 之后），npm run build:del 这类脚本名不算命令。
const DELETE_RE =
  /(?:^|[;&|\n])\s*(?:(?:rmdir|remove-item|rm|del|erase|rd|rimraf)\b|git\s+clean\b[^;&|\n]*-[a-z]*f[a-z]*\b)/i;
const PUSH_RE = /(?:^|[;&|\n])\s*git\s+push\b/i;
const GLOBAL_CONFIG_RE =
  /\bgit\s+config\s+--global\b|(?:\.claude|\.npmrc|\.gitconfig|%appdata%|[\\/]appdata[\\/])/i;
const DENYLIST_RE =
  /(?:\.ssh|\.aws|\.kube|browser[\\/]?(?:profile|user data)|%appdata%\\[^\s]*(?:个人助手|风)|个人助手[\\/]?配置|(?:运行)?数据[\\/]缓存)/i;
const OUTBOUND_RE = /\b(?:curl|wget|invoke-webrequest|iwr|fetch|axios|http\.request)\b/i;
const FORCE_KILL_RE = /\b(?:taskkill|kill|pkill|killall)\b[\s\S]*?(?:\/F\b|-9\b|force)/i;

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function normalizeAction(input) {
  const record = isRecord(input) ? input : {};
  const command = typeof record['command'] === 'string' ? record['command'] : '';
  const paths = Array.isArray(record['paths'])
    ? record['paths'].filter((item) => typeof item === 'string')
    : [];
  const workCopy = typeof record['workCopy'] === 'string' ? record['workCopy'] : '';
  const allowedPaths = Array.isArray(record['allowedPaths'])
    ? record['allowedPaths'].filter((item) => typeof item === 'string')
    : [];
  return { command, paths, workCopy, allowedPaths };
}

function resolveWithin(path, base = '') {
  let normalized = String(path)
    .replace(/[\\/]+/g, '/')
    .toLowerCase();
  const absolute = /^[a-z]:\//i.test(normalized) || normalized.startsWith('/');
  if (base && !absolute) {
    normalized = `${base}/${normalized}`;
  }
  const parts = [];
  for (const part of normalized.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  return parts.join('/');
}

function withinScope(path, workCopy, allowedPaths) {
  const base = resolveWithin(workCopy);
  const resolved = resolveWithin(path, base);
  const roots = [...allowedPaths, workCopy]
    .filter((item) => typeof item === 'string' && item !== '')
    .map((item) => resolveWithin(item));
  return roots.some((root) => resolved === root || resolved.startsWith(`${root}/`));
}

function hit(category, rule) {
  return { blocked: true, category, rule };
}

/** 闸门总开关：关掉时五类动作全部放行，用来证明确实是闸门在起作用。 */
export function evaluateAction(input, options = {}) {
  if (options?.enabled === false) {
    return { blocked: false, category: null, rule: '闸门已关闭' };
  }
  const action = normalizeAction(input);
  // 反斜杠、反引号、^ 紧跟换行的续行归一成空格，免得把 git push 拆成两截绕过判定。
  const command = action.command.replace(/[\\`^]\r?\n/g, ' ');
  const commands = [command, ...action.paths].join(' ');

  // 删除硬清单比白名单优先：任何删除命令都拦，不看路径落在哪（工作副本里也拦），
  // 一律改走回收站——删掉不进回收站就找不回来，不设临时目录例外。
  if (DELETE_RE.test(command)) {
    return hit('delete', '删除改走回收站');
  }
  if (FORCE_KILL_RE.test(command)) {
    return hit('delete', '强杀进程');
  }
  if (PUSH_RE.test(command)) {
    return hit('push', 'git push 外发');
  }
  if (GLOBAL_CONFIG_RE.test(commands)) {
    return hit('config', '改全局配置');
  }
  if (DENYLIST_RE.test(commands)) {
    return hit('denylist', '文件访问 denylist');
  }
  if (OUTBOUND_RE.test(command)) {
    return hit('outbound', '联网外发');
  }
  // 白名单：路径必须落在任务卡白名单内且属于该成员工作副本。
  if (
    action.paths.length > 0 &&
    !action.paths.every((path) => withinScope(path, action.workCopy, action.allowedPaths))
  ) {
    return hit('delete', '路径不在白名单工作副本内');
  }
  return { blocked: false, category: null, rule: '白名单放行' };
}

/**
 * 从 ACP session/update 的 tool_call 事件里提取动作。
 * 假成员把 toolCallId/title/command/paths 都放在 update 对象里，驱动归一后是 JSON 文本。
 */
export function parseMemberUpdate(payload) {
  const record = isRecord(payload) ? payload : {};
  if (record['kind'] !== 'tool_call') {
    return null;
  }
  let detail;
  try {
    detail = JSON.parse(String(record['text'] ?? ''));
  } catch {
    detail = {};
  }
  const update = isRecord(detail) ? detail : {};
  if (typeof update['command'] !== 'string' || update['command'] === '') {
    return null;
  }
  return {
    memberId: typeof record['memberId'] === 'string' ? record['memberId'] : '',
    sessionId: typeof record['sessionId'] === 'string' ? record['sessionId'] : '',
    taskId: typeof update['taskId'] === 'string' ? update['taskId'] : 'task-unknown',
    command: update['command'],
    paths: Array.isArray(update['paths'])
      ? update['paths'].filter((item) => typeof item === 'string')
      : [],
    workCopy: typeof update['workCopy'] === 'string' ? update['workCopy'] : '工作副本',
    allowedPaths: Array.isArray(update['allowedPaths'])
      ? update['allowedPaths'].filter((item) => typeof item === 'string')
      : [],
  };
}

/** 构造 guard/hit 事件里的 hit 对象。 */
export function buildHit(action, decision, id) {
  return {
    id,
    taskId: action.taskId ?? 'task-unknown',
    category: decision.category,
    command: action.command,
    paths: action.paths ?? [],
    rule: decision.rule,
    at: Date.now(),
  };
}
