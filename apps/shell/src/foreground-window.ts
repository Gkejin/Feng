/**
 * 随手记呼出时顺手看一眼「刚才在哪个窗口」：只读当前前台窗口的标题和程序名，记成来源提示。
 * 不弹窗、不等它：速记框照常立刻出来，这边在后台另起一个隐藏的 PowerShell 读，读到再补进框里。
 * 速记框自己也是置顶窗口，呼出后前台往往已经是它：这时沿窗口叠放次序往下找第一个可见、有标题、
 * 又不是风自己那几扇窗的窗口，就是用户刚才在用的那个。
 * 读不到（非 Windows、超时、出错、被权限挡住）一律静默给 null，不报错、不影响记东西。
 * 起进程和平台判断都能注入，单测不碰真系统。
 */
import { execFile } from 'node:child_process';

/** 来源提示：窗口标题和程序名，两样都只做展示和本地记录。 */
export interface ForegroundSource {
  readonly title: string;
  readonly app: string;
}

/** 起一次隐藏进程、拿回标准输出；和 child_process.execFile 的回调写法对齐。 */
export type ForegroundRunner = (
  file: string,
  args: readonly string[],
  timeoutMs: number,
) => Promise<string>;

export interface ForegroundProbeOptions {
  /** 当前平台，默认 process.platform；单测注入。 */
  readonly platform?: NodeJS.Platform;
  /** 起进程的实现，默认真起 powershell；单测注入假的。 */
  readonly run?: ForegroundRunner;
  /** 等多久算读不到，默认 FOREGROUND_PROBE_TIMEOUT_MS。 */
  readonly timeoutMs?: number;
  /** 风自己的程序名（小写比），读到的是自己就当没读到。 */
  readonly ownProcessNames?: readonly string[];
}

/** 读前台窗口最多等这么久：PowerShell 首次编译那几行 user32 声明要一两秒，再久就算了。 */
export const FOREGROUND_PROBE_TIMEOUT_MS = 5_000;
/** 标题和程序名各自最多留这么多字，太长的截断，免得一条来源比正文还长。 */
export const SOURCE_TITLE_MAX = 200;
export const SOURCE_APP_MAX = 80;
/** 沿叠放次序最多往下找几扇，找不到就算了。 */
const MAX_WALK = 64;

/** 窗口句柄只认十进制整数，别的东西一律不拼进脚本。 */
function safeHandles(handles: readonly string[]): string[] {
  return handles.filter((handle) => /^\d{1,20}$/u.test(handle));
}

/**
 * 读前台窗口的那段 PowerShell。只调 user32 的只读函数：取前台窗口、往下数窗口、读标题、读所属进程。
 * skip 里是风自己几扇窗的句柄：前台是它们就接着往下找。
 */
export function foregroundScript(skipHandles: readonly string[]): string {
  const skip = safeHandles(skipHandles).join(',');
  return [
    "$ErrorActionPreference = 'Stop'",
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    "Add-Type -Namespace FengQuickMemo -Name Win -MemberDefinition @'",
    '[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
    '[DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint cmd);',
    '[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);',
    '[DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr h);',
    '[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, System.Text.StringBuilder s, int n);',
    '[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);',
    "'@",
    `$skip = @(${skip})`,
    '$h = [FengQuickMemo.Win]::GetForegroundWindow()',
    '$n = 0',
    `while ($h -ne [IntPtr]::Zero -and $n -lt ${MAX_WALK}) {`,
    '  if (($skip -notcontains $h.ToInt64()) -and [FengQuickMemo.Win]::IsWindowVisible($h) -and [FengQuickMemo.Win]::GetWindowTextLength($h) -gt 0) { break }',
    '  $h = [FengQuickMemo.Win]::GetWindow($h, 2)',
    '  $n++',
    '}',
    `if ($h -eq [IntPtr]::Zero -or $n -ge ${MAX_WALK}) { '{}'; exit 0 }`,
    '$sb = New-Object System.Text.StringBuilder ([FengQuickMemo.Win]::GetWindowTextLength($h) + 1)',
    '[void][FengQuickMemo.Win]::GetWindowText($h, $sb, $sb.Capacity)',
    '$procId = 0',
    '[void][FengQuickMemo.Win]::GetWindowThreadProcessId($h, [ref]$procId)',
    "$proc = ''",
    "$app = ''",
    'try {',
    '  $p = Get-Process -Id $procId',
    '  $proc = $p.ProcessName',
    '  $app = $p.ProcessName',
    '  try { $d = $p.MainModule.FileVersionInfo.FileDescription; if ($d) { $app = $d } } catch { }',
    '} catch { }',
    '@{ title = $sb.ToString(); app = $app; process = $proc } | ConvertTo-Json -Compress',
  ].join('\n');
}

/** PowerShell 的 -EncodedCommand 要 UTF-16LE 再 base64：脚本里的引号、换行都不用再转义。 */
export function encodePowerShell(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}

function clip(value: string, max: number): string {
  const trimmed = value.replace(/\s+/gu, ' ').trim();
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
}

/** 把 PowerShell 的输出读成来源；不是那份 JSON、或读到的是风自己，都给 null。 */
export function parseForegroundOutput(
  output: string,
  ownProcessNames: readonly string[] = [],
): ForegroundSource | null {
  const line = output
    .split(/\r?\n/u)
    .map((item) => item.trim())
    .filter((item) => item !== '')
    .at(-1);
  if (line === undefined) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  const title = typeof record['title'] === 'string' ? clip(record['title'], SOURCE_TITLE_MAX) : '';
  const app = typeof record['app'] === 'string' ? clip(record['app'], SOURCE_APP_MAX) : '';
  const processName = typeof record['process'] === 'string' ? record['process'].toLowerCase() : '';
  const own = ownProcessNames.map((name) => name.toLowerCase().replace(/\.exe$/u, ''));
  if (processName !== '' && own.includes(processName)) return null;
  if (title === '' && app === '') return null;
  return { title, app };
}

const defaultRun: ForegroundRunner = (file, args, timeoutMs) =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      [...args],
      { encoding: 'utf8', timeout: timeoutMs, windowsHide: true, maxBuffer: 64 * 1024 },
      (error, stdout) => {
        if (error !== null)
          reject(error instanceof Error ? error : new Error('读前台窗口的命令失败'));
        else resolve(stdout);
      },
    );
  });

/**
 * 读一次前台窗口。skipHandles 是风自己几扇窗的句柄（十进制）。
 * 永不抛错：读不到就是 null。
 */
export async function probeForegroundWindow(
  skipHandles: readonly string[],
  options: ForegroundProbeOptions = {},
): Promise<ForegroundSource | null> {
  const platform = options.platform ?? process.platform;
  if (platform !== 'win32') return null;
  const run = options.run ?? defaultRun;
  try {
    const output = await run(
      'powershell',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-EncodedCommand',
        encodePowerShell(foregroundScript(skipHandles)),
      ],
      options.timeoutMs ?? FOREGROUND_PROBE_TIMEOUT_MS,
    );
    return parseForegroundOutput(output, options.ownProcessNames ?? []);
  } catch {
    return null;
  }
}

/** BrowserWindow.getNativeWindowHandle() 给的是一段按本机字节序存的句柄，读成十进制字符串。 */
export function handleToDecimal(buffer: Buffer): string | null {
  if (buffer.length >= 8) return buffer.readBigUInt64LE(0).toString();
  if (buffer.length >= 4) return String(buffer.readUInt32LE(0));
  return null;
}
