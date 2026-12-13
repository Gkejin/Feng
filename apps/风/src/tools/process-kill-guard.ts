import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { parseShellCommand, shellCommandWord, type ShellStatement } from './shell-words.ts';

/**
 * 命令执行前的批量结束进程防护。
 *
 * 一次会话里风会拉起多路后台任务（派活脚本、别的风会话等），
 * 按名字 / 命令行 / 通配结束进程会把无关任务一起杀掉。
 * 这里只允许「明确进程号 + 该进程号确属本会话拉起的子孙进程」这一种结束方式，
 * 其余一律在真正 spawn 之前挡回去。
 *
 * 命令先按 shell-words 拆语句、引号感知分词、递归展开套壳，再看每条语句里的
 * 结束进程意图；带不带路径、& 前缀、%变量% 路径、.Kill() 方法、tskill 同判。
 */

/** 拦下时回给模型的一句话。 */
export const KILL_GUARD_MESSAGE = '不要结束别的进程，派活脚本收尾会清你拉起的。';

export type KillCheck =
  { readonly verdict: 'allow' } | { readonly verdict: 'block'; readonly reason: string };

const block = (reason: string): KillCheck => ({ verdict: 'block', reason });
const allow: KillCheck = { verdict: 'allow' };

/** 归一化后的结束进程词。路径、.exe 后缀、大小写都已由 shellCommandWord 去掉。 */
type KillCommand =
  'taskkill' | 'stop-process' | 'kill' | 'pkill' | 'killall' | 'tskill' | 'kill-port';

const KILL_COMMANDS: readonly KillCommand[] = [
  'taskkill',
  'stop-process',
  'kill',
  'pkill',
  'killall',
  'tskill',
  'kill-port',
];

/** 按名字 / 端口结束（没有可核对的进程号），一律拦。 */
const BULK_KILL_COMMANDS: ReadonlySet<KillCommand> = new Set<KillCommand>([
  'pkill',
  'killall',
  'tskill',
  'kill-port',
]);

/** Stop-Process 除 -Id 外允许的明确参数；其余写法按拿不准处理。 */
const SAFE_STOP_PROCESS_FLAGS: ReadonlySet<string> = new Set([
  'force',
  'passthru',
  'whatif',
  'verbose',
  'debug',
]);

type KillScan =
  | { readonly kind: 'blocked'; readonly reason: string }
  | { readonly kind: 'pids'; readonly pids: readonly number[] };

const blockedKill = (reason: string): KillScan => ({ kind: 'blocked', reason });

/** 从词里认出结束进程命令：命令词取路径最后一段，未加引号的盘符路径也要认。 */
function killCommandOf(word: string): KillCommand | null {
  const name = shellCommandWord(word);
  for (const command of KILL_COMMANDS) {
    if (
      name === command ||
      name === `${command}.exe` ||
      name.endsWith(`.${command}`) ||
      name.endsWith(`${command}.exe`)
    ) {
      return command;
    }
  }
  return null;
}

/** 从匹配到的进程号文本里取全部数字。 */
function extractPids(captured: string): number[] {
  return captured.match(/\d+/g)?.map((digit) => Number(digit)) ?? [];
}

/**
 * 判一条语句里的结束进程意图：返回进程号交给调用方查归属，或给出拦下的理由。
 * 语句没有任何结束进程动作时返回 null。
 */
function scanKillStatement(statement: ShellStatement): KillScan | null {
  const { words } = statement;
  const pids: number[] = [];
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index] ?? '';
    const name = shellCommandWord(word);
    const command = killCommandOf(word);
    if (command === null) continue;
    // (.Kill()) / $_.Kill() 这类进程对象方法拿不到可核对的进程号。
    if (/\.kill$/i.test(name)) {
      return blockedKill('按进程对象方法结束进程，拿不到明确进程号');
    }
    const args = words.slice(index + 1).filter((arg) => arg !== '{' && arg !== '}');
    if (BULK_KILL_COMMANDS.has(command)) {
      return blockedKill('按名字或端口结束进程');
    }
    if (command === 'taskkill') {
      let hasPid = false;
      for (let argIndex = 0; argIndex < args.length; argIndex += 1) {
        const arg = args[argIndex] ?? '';
        const lower = arg.toLowerCase();
        if (
          lower === '/im' ||
          lower.startsWith('/im:') ||
          lower === '/fi' ||
          lower.startsWith('/fi:')
        ) {
          return blockedKill('taskkill 按镜像名或过滤器批量结束进程');
        }
        if (lower === '/pid' || lower.startsWith('/pid:')) {
          hasPid = true;
          const value = lower.startsWith('/pid:') ? arg.slice(5) : (args[argIndex + 1] ?? '');
          const found = extractPids(value);
          if (found.length === 0) return blockedKill('taskkill 的进程号拿不准');
          pids.push(...found);
          if (!lower.startsWith('/pid:')) argIndex += 1;
        }
      }
      if (!hasPid) return blockedKill('taskkill 没给出明确进程号');
      continue;
    }
    if (command === 'stop-process') {
      let hasId = false;
      for (let argIndex = 0; argIndex < args.length; argIndex += 1) {
        const flag = (args[argIndex] ?? '').toLowerCase().replace(/^-+/, '');
        if (flag === 'n' || 'name'.startsWith(flag) || 'processname'.startsWith(flag)) {
          return blockedKill('Stop-Process 按进程名批量结束进程');
        }
        if (flag === 'id') {
          hasId = true;
          const value = (args[argIndex + 1] ?? '').replace(/^:/, '');
          const found = extractPids(value);
          if (found.length === 0) return blockedKill('Stop-Process 的进程号拿不准');
          pids.push(...found);
          argIndex += 1;
          continue;
        }
        if (!SAFE_STOP_PROCESS_FLAGS.has(flag)) {
          return blockedKill('Stop-Process 的写法拿不准');
        }
      }
      if (!hasId) return blockedKill('Stop-Process 没给出明确进程号');
      continue;
    }
    // kill 只接受一串明确进程号；信号、变量、管道筛出来的目标都不算。
    if (args.length === 0) return blockedKill('kill 没给出明确进程号');
    for (const arg of args) {
      if (!/^\d+$/.test(arg)) return blockedKill('kill 的目标不是明确进程号');
      pids.push(Number(arg));
    }
  }
  return pids.length > 0 ? { kind: 'pids', pids } : null;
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
 * 拆语句和套壳后：按名字 / 通配 / 先筛再杀 → block；
 * 只含明确进程号且全部是自己子孙 → allow；
 * 含结束进程意图但识别不出安全写法 → block；普通命令 → allow。
 */
export function checkProcessKillCommand(
  command: string,
  isOwnDescendant: (pid: number) => boolean = isOwnDescendantPid,
): KillCheck {
  // 反斜杠统一按 Windows 路径分隔符处理再交给 shell-words：
  // 它的双引号分支对 \\X 有转义语义，会让 C:\\Windows 这类路径的命令词变形，
  // 换成 / 后路径最后一段（.exe 名）照样认得出，判定不受影响，真正执行的命令不变。
  const parsed = parseShellCommand(command.replace(/\\/g, '/'));
  if (parsed.ambiguous) {
    return block('命令写法看不出真正跑的是什么，按结束进程处理');
  }
  const pids: number[] = [];
  for (const statement of parsed.statements) {
    const words = statement.words.map((word) => word.toLowerCase());
    if (statement.command === 'wmic' && words.includes('process') && words.includes('delete')) {
      return block('wmic 按条件批量结束进程');
    }
    const verdict = scanKillStatement(statement);
    if (verdict === null) continue;
    if (verdict.kind === 'blocked') return block(verdict.reason);
    pids.push(...verdict.pids);
  }
  if (pids.length === 0) return allow;
  if (!pids.every((pid) => isOwnDescendant(pid))) {
    return block('目标进程不是本次会话拉起的子孙进程');
  }
  return allow;
}
