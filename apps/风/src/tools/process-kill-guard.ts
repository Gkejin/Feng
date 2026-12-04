import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

/**
 * 命令执行前的批量结束进程防护。
 *
 * 一次会话里风会拉起多路后台任务（派活脚本、别的风会话等），
 * 按名字 / 命令行 / 通配结束进程会把无关任务一起杀掉。
 * 这里只允许「明确进程号 + 该进程号确属本会话拉起的子孙进程」这一种结束方式，
 * 其余一律在真正 spawn 之前挡回去。
 */

/** 拦下时回给模型的一句话。 */
export const KILL_GUARD_MESSAGE = '不要结束别的进程，派活脚本收尾会清你拉起的。';

export type KillCheck =
  { readonly verdict: 'allow' } | { readonly verdict: 'block'; readonly reason: string };

const block = (reason: string): KillCheck => ({ verdict: 'block', reason });
const allow: KillCheck = { verdict: 'allow' };

/**
 * 「命令位置」的前缀：行首、空白，或 ; & | ( 反引号、$( 之后。
 * 只有作为独立 shell 词出现的结束进程命令才被识别，
 * 文件名里的 kill（如 dispatch-hung-kill.test.ts）不会被当成结束进程命令。
 * 全用非捕获组与零宽断言，保证后面的捕获组仍是进程号列表。
 */
const COMMAND_WORD_PREFIX = '(?:^|[\\s;&|(\\x60]|\\$\\()[ \\t]*(?<![-/\\\\._])';

/** 拼出「命令位置的结束进程词」；尾部词边界避免 kill 命中 killall 的前缀。 */
const commandWord = (word: string): string => COMMAND_WORD_PREFIX + word + '\\b';

/**
 * 「按名字 / 命令行 / 通配 / 先筛再杀」的写法——无论目标是哪个进程都拦。
 * 只在同一行内匹配，避免跨语句误判；管道符那条专门覆盖先筛后杀。
 */
const BULK_KILL_PATTERNS: readonly RegExp[] = [
  // taskkill 按镜像名或过滤器批量结束
  new RegExp(commandWord('taskkill') + '[^\\r\\n]*?\\/(?:IM|FI)\\b', 'i'),
  // PowerShell 按进程名结束（含常见缩写）
  new RegExp(commandWord('Stop-Process') + '[^\\r\\n]*?\\b-(?:Name|ProcessName|n)\\b', 'i'),
  // 按名字匹配的 Unix 命令
  new RegExp(commandWord('pkill'), 'i'),
  new RegExp(commandWord('killall'), 'i'),
  // wmic process ... delete
  /\bwmic\b[^\r\n]*\bprocess\b[^\r\n]*\bdelete\b/i,
  // 管道里先筛再结束进程（即使参数写成 -Id，目标也是筛出来的，不属明确进程号）
  /\|[^\r\n]*?(?<![-/\\._])\b(?:Stop-Process|taskkill|pkill|killall|kill)\b/i,
  // 给 kill 传信号而非明确进程号（kill -9 / kill -TERM / kill -- -1）
  new RegExp(commandWord('kill') + '[^\\r\\n]*?\\s-+\\d', 'i'),
];

/**
 * 明确进程号的写法。匹配整段调用（到分号 / 管道 / 换行为止），
 * 第一个捕获组是进程号列表，便于在校验通过后把这段从命令里抹掉。
 */
const EXPLICIT_PID_PATTERNS: readonly RegExp[] = [
  new RegExp(
    commandWord('Stop-Process') + '[^\\r\\n|;&]*?\\s-Id\\s*:?\\s*([\\d][\\d,\\s]*)[^\\r\\n|;&]*',
    'gi',
  ),
  new RegExp(
    commandWord('taskkill') + '[^\\r\\n|;&]*?\\/PID\\s+([\\d][\\d,\\s]*)[^\\r\\n|;&]*',
    'gi',
  ),
  new RegExp(commandWord('kill') + '[^\\r\\n|;&]*?\\s+([\\d][\\d\\s]*)', 'gi'),
];

/** 抹掉明确进程号调用后，命令里若还残留结束进程的意图，就说明有没识别到的写法。 */
const KILL_INTENT_PATTERN = new RegExp(
  commandWord('(?:Stop-Process|taskkill|pkill|killall|kill)') + '|\\bwmic\\b[^\\r\\n]*\\bdelete\\b',
  'i',
);

/** 从匹配到的捕获组里取全部进程号。 */
function extractPids(captured: string): number[] {
  return captured.match(/\d+/g)?.map((digit) => Number(digit)) ?? [];
}

/**
 * 查一个进程的父进程号。Unix 读 /proc；Windows 先试 wmic，再退回 PowerShell CIM。
 * 查不到一律返回 null（保守拦截，不把不认识的进程当自己人）。
 */
function getParentPid(pid: number): number | null {
  if (process.platform !== 'win32') {
    try {
      const status = readProcStatus(pid);
      const match = /^PPid:\s*(\d+)/m.exec(status);
      return match ? Number(match[1]) : null;
    } catch {
      return null;
    }
  }
  return getParentPidWindows(pid);
}

/** 单独抽出来，便于未来在非 Linux 的 Unix 上替换实现。 */
function readProcStatus(pid: number): string {
  // eslint 规则不限制 node:fs 的同步读取；这里是极短的小文件，且只在明确结束进程时触发。
  return readFileSync(`/proc/${pid}/status`, 'utf8');
}

function getParentPidWindows(pid: number): number | null {
  // wmic 在较新的 Windows 上可能被移除，失败就换 PowerShell；两者都失败则保守返回 null。
  try {
    const result = spawnSync(
      'wmic',
      ['process', 'where', `ProcessId=${pid}`, 'get', 'ParentProcessId'],
      { encoding: 'utf8', timeout: 2000, windowsHide: true },
    );
    if (result.status === 0) {
      const match = /\d+/.exec(result.stdout ?? '');
      if (match) return Number(match[0]);
    }
  } catch {
    // 落到 PowerShell 兜底
  }
  try {
    const script = `try { (Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").ParentProcessId } catch {}`;
    const result = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      {
        encoding: 'utf8',
        timeout: 3000,
        windowsHide: true,
      },
    );
    if (result.status === 0) {
      const match = /\d+/.exec(result.stdout ?? '');
      if (match) return Number(match[0]);
    }
  } catch {
    // 查不到就是查不到
  }
  return null;
}

/**
 * 默认判定：沿父进程链往上走，能走到当前风进程（process.pid）才算「自己拉起的子孙」。
 * 用 seen 防环；任何一环查不到父进程就判否。
 */
export function isOwnDescendantPid(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  let current = pid;
  const seen = new Set<number>();
  while (current > 0) {
    if (current === process.pid) return true;
    if (seen.has(current)) return false;
    seen.add(current);
    const parent = getParentPid(current);
    if (parent === null || parent <= 0) return false;
    current = parent;
  }
  return false;
}

/**
 * 执行前检查一条命令。
 * 批量 / 按名 / 通配 / 先筛再杀 → block；
 * 只含明确进程号且全部是自己子孙 → allow；
 * 含结束进程意图但识别不出安全写法 → block；普通命令 → allow。
 */
export function checkProcessKillCommand(
  command: string,
  isOwnDescendant: (pid: number) => boolean = isOwnDescendantPid,
): KillCheck {
  if (BULK_KILL_PATTERNS.some((pattern) => pattern.test(command))) {
    return block('按名字、命令行或通配批量结束进程');
  }

  const pids: number[] = [];
  let remaining = command;
  for (const pattern of EXPLICIT_PID_PATTERNS) {
    remaining = remaining.replace(pattern, (_match, captured: string) => {
      pids.push(...extractPids(captured));
      return '';
    });
  }

  if (KILL_INTENT_PATTERN.test(remaining)) {
    return block('结束进程的写法无法确认只作用于明确进程号');
  }
  if (pids.length === 0) return allow;

  if (!pids.every((pid) => isOwnDescendant(pid))) {
    return block('目标进程不是本次会话拉起的子孙进程');
  }
  return allow;
}
