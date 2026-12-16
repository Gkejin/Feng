/**
 * 把本地错误翻成用户能懂、能接着操作的一句话。
 * 只输出固定的中文指引，不回显原始报错，避免泄露令牌、密码和本机路径。
 * 纯逻辑，主进程和界面共用，不依赖 node 模块。
 */

/**
 * 下一步按钮的种类。界面按种类接动作，接不上的种类不出按钮：
 * retry 重试；settings 打开设置；switchModel 打开派活规则换个模型；
 * butler 把脱敏后的错误摘要填进主助手的对话；dismiss 关掉提示。
 * 不设「查文档」：项目里还没有对应的说明页，不编网址。
 */
export type ErrorActionKind = 'retry' | 'settings' | 'switchModel' | 'butler' | 'dismiss';

export interface ErrorGuidance {
  title: string;
  explanation: string;
  actions: readonly { label: string; kind: ErrorActionKind }[];
}

type ActionKind = ErrorActionKind;

const action = (label: string, kind: ActionKind) => ({ label, kind });
const guidance = (title: string, explanation: string, ...actions: Action[]): ErrorGuidance => ({
  title,
  explanation,
  actions,
});

interface Action {
  label: string;
  kind: ActionKind;
}

const OFFLINE: ErrorGuidance = guidance(
  '网络连接不上',
  '设备可能已离线或网络暂时中断，请检查网络连接后重试。',
  action('检查网络后重试', 'retry'),
  action('查看网络设置', 'settings'),
  action('知道了', 'dismiss'),
);
const TIMEOUT: ErrorGuidance = guidance(
  '等待回应超时',
  '操作没有在预期时间内完成，可能是网络较慢或服务暂时没有回应，请稍后重试。',
  action('重试', 'retry'),
  action('查看连接设置', 'settings'),
  action('知道了', 'dismiss'),
);
const PERMISSION: ErrorGuidance = guidance(
  '没有操作权限',
  '系统拒绝了这项操作，请确认相关文件或目录允许当前账户访问。',
  action('检查权限设置', 'settings'),
  action('重试', 'retry'),
  action('知道了', 'dismiss'),
);
const MISSING_PATH: ErrorGuidance = guidance(
  '找不到文件或目录',
  '相关路径可能已被移动或删除，请确认位置正确，或重新选择目标位置。',
  action('重新选择位置', 'settings'),
  action('重试', 'retry'),
  action('知道了', 'dismiss'),
);
const VERSION_CONFLICT: ErrorGuidance = guidance(
  '版本不兼容',
  '相关组件或依赖的版本对不上，请更新到兼容版本，或恢复之前的版本。',
  action('检查版本与更新', 'settings'),
  action('重试', 'retry'),
  action('知道了', 'dismiss'),
);
const CAPACITY: ErrorGuidance = guidance(
  '容量已达上限',
  '当前空间或配额已用完，请清理不需要的内容，或调整容量上限后重试。',
  action('清理空间或调整配额', 'settings'),
  action('重试', 'retry'),
  action('知道了', 'dismiss'),
);
const QUOTA_EXHAUSTED: ErrorGuidance = guidance(
  '额度已用完',
  '当前账号的可用额度已经耗尽，可以先换个模型接着做，或等额度恢复后重试。',
  action('换个模型', 'switchModel'),
  action('查看额度设置', 'settings'),
  action('知道了', 'dismiss'),
);
const LOGIN_EXPIRED: ErrorGuidance = guidance(
  '登录已过期',
  '登录状态已经失效，请重新登录后再继续。',
  action('重新登录', 'settings'),
  action('知道了', 'dismiss'),
);
const DISK_SPACE: ErrorGuidance = guidance(
  '磁盘空间不足',
  '磁盘没有足够空间完成操作，请清理临时文件或不需要的大文件后重试。',
  action('打开存储设置', 'settings'),
  action('重试', 'retry'),
  action('知道了', 'dismiss'),
);
const COMMAND_NOT_FOUND: ErrorGuidance = guidance(
  '找不到所需命令',
  '相关工具可能未安装，或未加入系统的命令搜索路径，请检查安装和路径设置。',
  action('检查工具与路径设置', 'settings'),
  action('重试', 'retry'),
  action('知道了', 'dismiss'),
);
const PLUGIN_LOAD_FAILED: ErrorGuidance = guidance(
  '插件加载失败',
  '插件可能损坏或与当前版本不兼容，请重新安装或更新插件，也可先关闭它。',
  action('检查插件设置', 'settings'),
  action('重新加载', 'retry'),
  action('暂时关闭插件', 'settings'),
  action('知道了', 'dismiss'),
);
const UPDATE_FAILED: ErrorGuidance = guidance(
  '更新未完成',
  '更新可能因网络中断或安装包不完整而失败，请检查网络和磁盘空间后重试。',
  action('重试更新', 'retry'),
  action('查看更新设置', 'settings'),
  action('知道了', 'dismiss'),
);
const UNKNOWN: ErrorGuidance = guidance(
  '操作没有完成',
  '遇到暂时无法识别的错误，请重试；如果仍然失败，可以问风怎么处理。',
  action('重试', 'retry'),
  action('问风怎么处理', 'butler'),
  action('知道了', 'dismiss'),
);

/** 只读有限层错误字段用于分类；不拼接、不展示字段原文。 */
function describeInput(input: unknown): { code: string; name: string; message: string } {
  let code = '';
  let name = '';
  let message = '';
  let current: unknown = input;
  const seen = new Set<unknown>();
  for (let depth = 0; depth < 4; depth += 1) {
    if (current === null || typeof current !== 'object' || seen.has(current)) {
      break;
    }
    seen.add(current);
    try {
      const value = current as Record<string, unknown>;
      if (typeof value['code'] === 'string') code += `\n${value['code']}`;
      if (typeof value['name'] === 'string') name += `\n${value['name']}`;
      if (typeof value['message'] === 'string') message += `\n${value['message']}`;
      current = value['cause'];
    } catch {
      // 错误对象可能有会抛错的 getter；分类失败时走安全兜底。
      break;
    }
  }
  return { code, name, message };
}

export function explainError(input: unknown): ErrorGuidance {
  const { code, name, message } = describeInput(input);
  const text = `${code}\n${name}\n${typeof input === 'string' ? input : message}`.toLowerCase();
  const has = (pattern: RegExp) => pattern.test(text);

  if (has(/^plugin_not_found$/m)) return PLUGIN_LOAD_FAILED;
  if (has(/^base_disconnected$/m)) return OFFLINE;
  if (has(/^base_not_ready$/m)) return TIMEOUT;
  if (has(/^command_timeout$/m)) return TIMEOUT;
  if (has(/^unload_blocked$/m)) {
    return guidance(
      '成员还在忙',
      '这个成员手里还有没结束的活，等它结束后再卸载。',
      action('知道了', 'dismiss'),
    );
  }

  // 先识别外层更具体的故障，避免「更新时断网」被归成普通网络错误。
  if (
    has(
      /(?:update|upgrade|updater)[\s_-]*(?:fail|error)|(?:fail|error)[\s_-]*(?:update|upgrade)|更新.{0,6}(?:失败|出错)|升级.{0,6}(?:失败|出错)/,
    )
  ) {
    return UPDATE_FAILED;
  }
  if (
    has(
      /(?:fail|error|unable)(?:ed|ure)?[\s_-]*(?:to[\s_-]*)?load(?:ing)?[\s_-]*plugin|plugin[\s_-]*(?:load|install|activate)[\s_-]*(?:fail|error)|插件.{0,6}(?:加载|装载|安装|启用).{0,6}(?:失败|出错)/,
    )
  ) {
    return PLUGIN_LOAD_FAILED;
  }
  if (
    has(
      /command[\s_-]*not[\s_-]*found|(?:spawn|exec)[\s_-]*\S*[\s_-]*enoent|enoent[\s\S]*command|命令.{0,8}(?:不存在|找不到)|无法识别.{0,8}命令/,
    )
  ) {
    return COMMAND_NOT_FOUND;
  }
  if (
    has(
      /enoent|enotdir|no such file or directory|cannot find (?:the )?file|找不到.{0,8}(?:文件|目录|路径)/,
    )
  ) {
    return MISSING_PATH;
  }
  if (
    has(
      /eacces|eperm|access[\s_-]*denied|permission[\s_-]*denied|operation not permitted|权限不足|没有.{0,6}权限|拒绝访问/,
    )
  ) {
    return PERMISSION;
  }
  if (has(/enospc|edquot|no space left on device|disk (?:is )?full|磁盘.{0,8}(?:空间不足|已满)/)) {
    return DISK_SPACE;
  }
  if (
    has(
      /eresolve|epeer|version[\s_-]*conflict|peer[\s_-]*dependency|incompatible[\s_-]*(?:version|dependency)|merge[\s_-]*conflict|版本冲突|版本不兼容/,
    )
  ) {
    return VERSION_CONFLICT;
  }
  if (
    has(
      /quota[\s_-]*(?:exhausted|depleted|used[\s_-]*up)|out[\s_-]*of[\s_-]*quota|额度.{0,6}(?:用完|用尽|耗尽)|配额.{0,6}耗尽/,
    )
  ) {
    return QUOTA_EXHAUSTED;
  }
  if (
    has(
      /login[\s_-]*expired|session[\s_-]*expired|token[\s_-]*expired|unauthorized|(?:^|\D)401(?:\D|$)|登录.{0,6}(?:过期|失效)|会话.{0,6}(?:过期|失效)|凭证.{0,6}(?:过期|失效)/,
    )
  ) {
    return LOGIN_EXPIRED;
  }
  if (
    has(
      /enomem|emfile|enfile|quota[\s_-]*exceeded|capacity[\s_-]*exceeded|storage[\s_-]*limit|too many requests|payload too large|request entity too large|content too large|esize|efbig|容量超限|超出.{0,6}(?:容量|配额)|配额.{0,6}(?:超限|用完)/,
    )
  ) {
    return CAPACITY;
  }
  if (
    has(
      /etimedout|timeout|timed[\s_-]*out|econnrefused|econnreset|eai_again|enotfound|ehostunreach|enetunreach|enetdown|econnaborted|epipe|err_internet_disconnected|network[\s_-]*(?:error|failed|unreachable)|fetch[\s_-]*failed|socket hang up|网络.{0,8}(?:断开|离线|不可用|连接失败|异常)|连接超时|离线/,
    )
  ) {
    return name.includes('TimeoutError') ||
      code.includes('ETIMEDOUT') ||
      has(
        /timeout|timed[\s_-]*out|econnrefused|econnreset|ehostunreach|enetunreach|enetdown|econnaborted|epipe|socket hang up|连接超时|超时/,
      )
      ? TIMEOUT
      : OFFLINE;
  }
  return UNKNOWN;
}

/** 额度重置解析结果：window 是能认出的配额周期，认不出时留 undefined；resetAt 是 epoch 毫秒。 */
export interface QuotaResetInfo {
  readonly window: 'five_hour' | 'weekly' | undefined;
  readonly resetAt: number;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** 取形如 "resetsAt": 1764938400 / resets_at: 1764938400 的数字字段（秒）。 */
function numericField(text: string, key: string): number | null {
  const match = new RegExp(`["']?${key}["']?\\s*:\\s*(\\d+)`, 'i').exec(text);
  return match ? Number(match[1]) : null;
}

/** 取形如 "rateLimitType": "five_hour" 的字符串字段。 */
function wordField(text: string, key: string): string | null {
  const match = new RegExp(`["']?${key}["']?\\s*:\\s*["']?([a-z_]+)`, 'i').exec(text);
  return match ? (match[1] ?? '').toLowerCase() : null;
}

/**
 * 把某个时区的「几点几分」换成相对 at 最近的未来时刻（epoch 毫秒）。
 * 用 Intl 取目标时区相对 UTC 的偏移，迭代两次消化夏令时；认不出时区返回 null。
 */
function nextZonedClock(at: number, hour: number, minute: number, timeZone: string): number | null {
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return null;
  }

  const readParts = (instant: number): Record<string, number> => {
    const values: Record<string, number> = {};
    for (const part of formatter.formatToParts(new Date(instant))) {
      if (part.type !== 'literal') values[part.type] = Number(part.value);
    }
    return values;
  };
  const offsetMs = (instant: number): number => {
    const parts = readParts(instant);
    const wallAsUtc = Date.UTC(
      parts['year'] ?? 1970,
      (parts['month'] ?? 1) - 1,
      parts['day'] ?? 1,
      parts['hour'] ?? 0,
      parts['minute'] ?? 0,
      parts['second'] ?? 0,
    );
    return wallAsUtc - Math.floor(instant / 1000) * 1000;
  };

  const local = readParts(at);
  const baseDay = Date.UTC(local['year'] ?? 1970, (local['month'] ?? 1) - 1, local['day'] ?? 1);
  for (let dayOffset = 0; dayOffset < 3; dayOffset += 1) {
    const targetLocal = baseDay + dayOffset * DAY_MS + hour * HOUR_MS + minute * MINUTE_MS;
    let candidate = targetLocal;
    for (let pass = 0; pass < 3; pass += 1) {
      const next = targetLocal - offsetMs(candidate);
      if (next === candidate) break;
      candidate = next;
    }
    if (candidate > at) return candidate;
  }
  return null;
}

/**
 * 从报错原文认出额度重置时刻。
 * at 是收到报错的时刻（epoch 毫秒）；相对时长从它起算，带时区的钟点取最近的未来时刻。
 * 认 Claude 的人话与结构字段、Antigravity 的「Resets in XhYmZs」、
 * Codex 的 resets_at + window_minutes；Gemini CLI 已停运营，不认它的写法。
 * 认不出返回 null。
 */
export function parseQuotaReset(text: unknown, at: number): QuotaResetInfo | null {
  const raw =
    typeof text === 'string'
      ? text
      : text === null || text === undefined
        ? ''
        : (() => {
            try {
              return JSON.stringify(text) ?? '';
            } catch {
              return '';
            }
          })();
  if (!raw) return null;

  // 结构化字段最准，优先用；字段里的秒时间戳直接换算成毫秒。
  const claudeReset = numericField(raw, 'resetsAt');
  if (claudeReset !== null) {
    const type = wordField(raw, 'rateLimitType');
    const window = type === 'five_hour' ? 'five_hour' : type === 'seven_day' ? 'weekly' : undefined;
    return { window, resetAt: claudeReset * 1000 };
  }
  const codexReset = numericField(raw, 'resets_at');
  if (codexReset !== null) {
    const minutes = numericField(raw, 'window_minutes');
    const window = minutes === 300 ? 'five_hour' : minutes === 10080 ? 'weekly' : undefined;
    return { window, resetAt: codexReset * 1000 };
  }

  // 「resets 9pm (Asia/Manila)」这类带时区的钟点：按该时区取最近的未来时刻。
  const clock =
    /(?:^|[^\w])resets?\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*\(([^()]+)\)/i.exec(raw);
  if (clock) {
    let hour = Number(clock[1]);
    const minute = clock[2] ? Number(clock[2]) : 0;
    const meridiem = (clock[3] ?? '').toLowerCase();
    if (meridiem === 'pm' && hour < 12) hour += 12;
    if (meridiem === 'am' && hour === 12) hour = 0;
    if (hour > 23 || minute > 59) return null;
    const zone = (clock[4] ?? '').trim();
    const resetAt = nextZonedClock(at, hour, minute, zone);
    if (resetAt === null) return null;
    const window = /\b(?:5[-\s]?hour|five[-\s]?hour)\b/i.test(raw)
      ? 'five_hour'
      : /\b(?:7[-\s]?day|seven[-\s]?day|weekly)\b/i.test(raw)
        ? 'weekly'
        : undefined;
    return { window, resetAt };
  }

  // Antigravity：「Resets in 3h28m48s.」
  const relative = /\bresets?\s+in\s+(\d+)\s*h(?:\s*(\d+)\s*m)?(?:\s*(\d+)\s*s)?/i.exec(raw);
  if (relative) {
    const hours = Number(relative[1]);
    const minutes = relative[2] ? Number(relative[2]) : 0;
    const seconds = relative[3] ? Number(relative[3]) : 0;
    return {
      window: undefined,
      resetAt: at + hours * HOUR_MS + minutes * MINUTE_MS + seconds * 1000,
    };
  }

  return null;
}
