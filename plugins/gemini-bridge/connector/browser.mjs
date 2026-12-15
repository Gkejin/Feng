/**
 * 后台开关 Chrome：题来了扩展没连上就从命令行在后台起 Chrome，用完关掉。
 *
 * 程序强制执行的行为边界（不依赖人工记忆）：
 * - 要用的时候再开，命令行起、在后台跑，不跳到前台、不抢焦点（窗口最小化、不激活）；
 * - 执行过程中不关（有题在排、在跑、在等审方案都算）；
 * - 收回报告之后就关，别占内存；只关风自己起的那个 Chrome，用户自己开的页一个都不碰。
 *
 * 只认 Windows：别的系统不自动开，照旧报「扩展没连上」。
 */
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import process from 'node:process';

/** 记「这个 Chrome 是风起的」的标记文件：连接器换人接班后也认得出该不该由它来关。 */
export const BROWSER_MARK_FILE = '浏览器.json';

/**
 * 后台起 Chrome 带的开关：后台标签页的定时器不降频、渲染进程不降优先级、被挡住的窗口不当成隐藏。
 * 题目页在后台标签页里跑，不带这几条时页面计时器会被压到每秒一次甚至每分钟一次。
 */
export const CHROME_BACKGROUND_FLAGS = [
  '--disable-background-timer-throttling',
  '--disable-renderer-backgrounding',
  '--disable-backgrounding-occluded-windows',
];

/** WScript.Shell.Run 的窗口样式 7：最小化显示，当前活动窗口保持活动（不抢焦点、不跳到前台）。 */
export const MINIMIZED_NO_ACTIVATE = 7;

const LIST_TIMEOUT_MS = 15 * 1000;
const EXIT_WAIT_MS = 20 * 1000;
const EXIT_POLL_MS = 1000;
const PID_WAIT_MS = 15 * 1000;
/** Windows 文件时间（1601 年起的 100 纳秒数）和 Unix 毫秒差这么多：拿它把 Date.now() 换成文件时间比创建时间。 */
const WINDOWS_EPOCH_DIFF = 116444736000000000n;

/** 找 Chrome：GEMINI_CHROME_PATH 指定的优先，再按三个常见安装位置找。找不到回空串。 */
export function findChromePath(env = process.env, exists = existsSync) {
  const override = env['GEMINI_CHROME_PATH'];
  if (typeof override === 'string' && override.trim() !== '' && exists(override.trim())) {
    return override.trim();
  }
  const roots = [env['ProgramFiles'], env['ProgramFiles(x86)'], env['LOCALAPPDATA']];
  for (const root of roots) {
    if (typeof root !== 'string' || root === '') continue;
    const candidate = join(root, 'Google', 'Chrome', 'Application', 'chrome.exe');
    if (exists(candidate)) return candidate;
  }
  return '';
}

/** PowerShell 单引号字符串里的单引号要写两遍。 */
function psQuote(text) {
  return "'" + String(text).replace(/'/g, "''") + "'";
}

/** 交给 WScript.Shell.Run 的整条命令：Chrome 路径带双引号，后面跟开关。 */
export function chromeCommandLine(chromePath, flags = CHROME_BACKGROUND_FLAGS) {
  return ['"' + chromePath + '"', ...flags].join(' ');
}

/** 用 WScript.Shell.Run 起 Chrome 的 PowerShell 脚本：样式 7 = 最小化且不激活，不等它退出。 */
export function launchScript(chromePath, flags = CHROME_BACKGROUND_FLAGS) {
  return (
    '$shell = New-Object -ComObject WScript.Shell; [void]$shell.Run(' +
    psQuote(chromeCommandLine(chromePath, flags)) +
    ', ' +
    MINIMIZED_NO_ACTIVATE +
    ', $false)'
  );
}

export function runFile(file, args, timeoutMs = LIST_TIMEOUT_MS) {
  return new Promise((resolveRun) => {
    try {
      execFile(
        file,
        args,
        { windowsHide: true, timeout: timeoutMs, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 },
        (error, stdout) => resolveRun({ ok: !error, stdout: String(stdout ?? '') }),
      );
    } catch {
      resolveRun({ ok: false, stdout: '' });
    }
  });
}

/**
 * 列出 chrome.exe 进程：[{ pid, parentPid, main, created, mine }]。
 * main = 命令行里没有 --type= 的浏览器主进程；created = 创建时间（Windows 文件时间，十进制串，超出整数精度所以不转数）；
 * mine = 是不是当前 Windows 账户起的（别的账户开着 Chrome，当前用户这边还是没得用）。
 */
export async function listChromeProcesses(run = runFile) {
  // 顺带问一句属主：拿不到属主（提权进程之类）就当不是当前账户的，宁可不认。
  // 属主要用 Invoke-CimMethod 问：Get-CimInstance 拿到的对象没有 GetOwner() 方法（那是 Get-WmiObject 的），
  // 直接调会报错、属主恒为空，所有 Chrome 都认成别的账户的——Chrome 开着也当没开，每次交题都再起一遍，
  // 换新代码页跟着反复打开、扩展反复重载，起出来的也认不出、用完关不掉（2026-12-15 实测两题 no-page:not-loaded）。
  const script =
    '$me = "$env:USERDOMAIN\\$env:USERNAME"; ' +
    'Get-CimInstance Win32_Process -Filter "Name=\'chrome.exe\'" | ' +
    'ForEach-Object { $o = Invoke-CimMethod -InputObject $_ -MethodName GetOwner; "$($_.ProcessId)`t$($_.ParentProcessId)`t$([int]($_.CommandLine -notmatch \'--type=\'))`t$($_.CreationDate.ToFileTimeUtc())`t$([int](("$($o.Domain)\\$($o.User)") -eq $me))" }';
  const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]);
  if (!out.ok) return null;
  const rows = [];
  for (const line of out.stdout.split(/\r?\n/)) {
    const [pid, parentPid, main, created, mine] = line.trim().split('\t');
    if (!/^\d+$/.test(pid ?? '')) continue;
    rows.push({
      pid: Number(pid),
      parentPid: Number(parentPid),
      main: main === '1',
      created: /^\d+$/.test(created ?? '') ? created : '',
      mine: mine === '1',
    });
  }
  return rows;
}

/**
 * 这个进程还是不是当初起的那个 Chrome：进程号对上、名字是 chrome.exe，创建时间也要对上。
 * 进程号被系统重用给别的程序（或用户自己开的 Chrome）时创建时间对不上，就不会当成风起的去关。
 * 回 'alive'（就是那个 Chrome）、'gone'（没了或换成了别的程序）、'unknown'（查询失败，不确定）、
 * 'unverified'（标记里没创建时间，认不准）：后两种都不算风起的，也不能拿它去结束进程。
 */
export async function chromeAlive(pid, created = '', run = runFile) {
  const script =
    'Get-CimInstance Win32_Process -Filter "ProcessId=' +
    Number(pid) +
    '" | ForEach-Object { "$($_.Name)`t$($_.CreationDate.ToFileTimeUtc())" }';
  const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]);
  // 查询失败只当「不确定」：要结束进程得先确定它还是那个 Chrome，不能把查询失败当成还活着。
  if (!out.ok) return 'unknown';
  const [name, when] = out.stdout.trim().split('\t');
  if (!/^chrome\.exe$/i.test(name ?? '')) return 'gone';
  // 标记里没有创建时间就认不准是不是当初起的那个（进程号会被重用），不当成风起的。
  if (typeof created !== 'string' || created === '') return 'unverified';
  if (when !== created) return 'gone';
  return 'alive';
}

function sleep(ms) {
  return new Promise((resolveSleep) => globalThis.setTimeout(resolveSleep, ms));
}

/**
 * 真机上的开关：bridge 只用 ensureOpen / isOurs / forget / ensureClosed / markedSync 这五样，
 * 单测换成假的，不碰真浏览器。
 */
export function createBrowserController(options = {}) {
  const stateDir = typeof options.stateDir === 'string' ? options.stateDir : '';
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  // 单测换成假的：run 模拟 PowerShell/taskkill 的输出，wait 不真等。
  const run = typeof options.run === 'function' ? options.run : runFile;
  const wait = typeof options.wait === 'function' ? options.wait : sleep;
  const exists = typeof options.exists === 'function' ? options.exists : existsSync;
  // 单测换成假的：改名失败时能看出旧标记还在、没被写了一半的新内容盖掉。
  const rename = typeof options.rename === 'function' ? options.rename : renameSync;
  const markPath = stateDir === '' ? '' : join(stateDir, BROWSER_MARK_FILE);

  function readMark() {
    // 用注入的 exists 判断：单测换成假文件系统后不能还去查真磁盘。
    if (markPath === '' || !exists(markPath)) return undefined;
    try {
      const mark = JSON.parse(readFileSync(markPath, 'utf8'));
      if (!Number.isInteger(mark?.pid) || mark.pid <= 0) return undefined;
      return { pid: mark.pid, created: typeof mark.created === 'string' ? mark.created : '' };
    } catch {
      return undefined;
    }
  }

  function writeMark(pid, created) {
    if (markPath === '') return;
    const tmpPath = markPath + '.tmp';
    try {
      mkdirSync(dirname(markPath), { recursive: true });
      // 先写临时文件再改名：写到一半崩了也不会留下半个标记，下次还认得出该不该关。
      writeFileSync(tmpPath, JSON.stringify({ pid, created, launchedAt: Date.now() }), 'utf8');
      rename(tmpPath, markPath);
    } catch {
      /* 记不下来只是关不掉，不影响交题 */
      try {
        rmSync(tmpPath, { force: true });
      } catch {
        /* 临时文件删不掉，下次写标记时盖掉 */
      }
    }
  }

  function forget() {
    if (markPath === '') return;
    try {
      rmSync(markPath, { force: true });
    } catch {
      /* 删不掉下次再删 */
    }
  }

  /**
   * 保证有 Chrome 在跑：已经有就不再起（再起一次会在已开的 Chrome 里弹新窗口抢前台），
   * 没有就后台最小化起一个、记下主进程号。回 { launched } 或 { error }。
   */
  async function ensureOpen(launchOptions = {}) {
    if (platform !== 'win32') return { launched: false, error: '' };
    // 起始页：平常不给（Chrome 开它的新标签页）；扩展后台还在跑旧代码时给换新代码页。
    const startUrl =
      typeof launchOptions.startUrl === 'string' &&
      /^chrome-extension:\/\/[a-p]{32}\//.test(launchOptions.startUrl)
        ? launchOptions.startUrl
        : '';
    const before = await listChromeProcesses(run);
    if (before === null) return { launched: false, error: '查不了 Chrome 有没有在跑' };
    // 只算当前账户的 Chrome：别的 Windows 账户开着浏览器，当前用户这边还是没得用。
    if (before.some((row) => row.mine)) return { launched: false };
    const chromePath = findChromePath(env, exists);
    if (chromePath === '') {
      return {
        launched: false,
        error: '没找到 Chrome：装好谷歌浏览器，或用 GEMINI_CHROME_PATH 指定 chrome.exe',
      };
    }
    // 等这条 PowerShell 跑完（Run 不等 Chrome，一两秒就回）：用 detached 起的 PowerShell 实测起不来 Chrome。
    // Chrome 不在连接器的作业对象里，连接器退出也不会带走它，用完由 ensureClosed 关。
    // 起之前的进程号、起的时刻：起完只认这次新出来的主进程，用户正好也开着 Chrome 时不认错。
    const beforePids = new Set(before.map((row) => row.pid));
    const launchedAt = Date.now();
    const launchedFileTime = BigInt(launchedAt) * 10000n + WINDOWS_EPOCH_DIFF;
    const launched = await run('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      launchScript(
        chromePath,
        startUrl === '' ? CHROME_BACKGROUND_FLAGS : [...CHROME_BACKGROUND_FLAGS, startUrl],
      ),
    ]);
    if (!launched.ok) return { launched: false, error: '后台打开 Chrome 失败：PowerShell 没跑成' };
    // 记下主进程号和创建时间：等它出来（冷启动一两秒），等不到也照样算起过，只是用完关不了。
    // 起之前就在的进程号、创建时间早于这次起的、查不到创建时间的都不是风起的：宁可不记，不误关。
    for (let waited = 0; waited < PID_WAIT_MS; waited += EXIT_POLL_MS) {
      await wait(EXIT_POLL_MS);
      const rows = await listChromeProcesses(run);
      const main = rows?.find(
        (row) =>
          row.main &&
          row.mine &&
          !beforePids.has(row.pid) &&
          row.created !== '' &&
          BigInt(row.created) >= launchedFileTime,
      );
      if (main !== undefined) {
        writeMark(main.pid, main.created);
        break;
      }
    }
    return { launched: true };
  }

  /** 标记在、那个 Chrome 还活着（进程号和创建时间都对上），就是风起的；对不上顺手删标记。 */
  async function isOurs() {
    const mark = readMark();
    if (mark === undefined) return false;
    const state = await chromeAlive(mark.pid, mark.created, run);
    if (state === 'alive') return true;
    // 查不准时按还活着算：这时候删标记，风起的 Chrome 就再也没人关得掉了。
    if (state === 'unknown') return true;
    forget();
    return false;
  }

  /** 同步看一眼有没有标记（连接器退出前用，来不及查进程）。 */
  function markedSync() {
    return readMark() !== undefined;
  }

  /** 扩展关完窗口后兜底：等主进程退出；还在就按窗口发关闭（不强杀），退了就删标记。 */
  async function ensureClosed() {
    const mark = readMark();
    if (mark === undefined) return true;
    for (let waited = 0; waited < EXIT_WAIT_MS; waited += EXIT_POLL_MS) {
      const state = await chromeAlive(mark.pid, mark.created, run);
      if (state === 'gone' || state === 'unverified') {
        forget();
        return true;
      }
      // 查不准就不结束进程：宁可留着那个 Chrome 下次再关，也不误杀进程号被重用后的别的程序。
      if (state === 'unknown') return false;
      await wait(EXIT_POLL_MS);
    }
    await run('taskkill.exe', ['/PID', String(mark.pid), '/T']);
    await wait(EXIT_POLL_MS * 3);
    const after = await chromeAlive(mark.pid, mark.created, run);
    if (after === 'gone' || after === 'unverified') {
      forget();
      return true;
    }
    return false;
  }

  return { ensureOpen, isOurs, forget, ensureClosed, markedSync };
}
