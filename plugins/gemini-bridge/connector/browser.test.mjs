/*
 * 后台开关 Chrome（browser.mjs）：PowerShell、tasklist 这些外部命令全换成假的，不碰真浏览器。
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BROWSER_MARK_FILE,
  CHROME_BACKGROUND_FLAGS,
  MINIMIZED_NO_ACTIVATE,
  chromeCommandLine,
  createBrowserController,
  findChromePath,
  launchScript,
  listChromeProcesses,
  runFile,
} from './browser.mjs';

const tempDirs = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0))
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

function temp() {
  const dir = mkdtempSync(join(tmpdir(), 'gemini-browser-'));
  tempDirs.push(dir);
  return dir;
}

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const RELOAD_PAGE = 'chrome-extension://dkfjckffdmlmjhciddfibbopjpnllnmd/src/reload.html';

/** Date.now() 的毫秒换成 Windows 文件时间（1601 年起的 100 纳秒数）的十进制串，和真机 PowerShell 报的一样。 */
function fileTime(ms = Date.now()) {
  return String(BigInt(Math.floor(ms)) * 10000n + 116444736000000000n);
}

/** 这次起的进程的创建时间：比真起的那一刻晚一分钟，免得比时刻时卡在毫秒边界上。 */
function freshCreated() {
  return fileTime(Date.now() + 60_000);
}

/**
 * 假的外部命令：processes 是现在有哪些 chrome.exe（[{ pid, main, created, name, other }]），
 * 起 Chrome 时按 afterLaunch 换成新的一批；calls 记下每次调用。
 * other = 别的 Windows 账户开的；options.failPidQuery = 按进程号查的那条 PowerShell 查不出来。
 */
function fakeRun(initial, afterLaunch = [], options = {}) {
  const state = { processes: initial, calls: [] };
  const run = async (file, args) => {
    const script = String(args[args.length - 1] ?? '');
    state.calls.push({ file, args, script });
    if (file === 'taskkill.exe') {
      state.processes = [];
      return { ok: true, stdout: '' };
    }
    if (script.includes('WScript.Shell')) {
      state.processes = afterLaunch.map((p) => ({ ...p, created: p.created ?? freshCreated() }));
      return { ok: true, stdout: '' };
    }
    if (script.includes("Name='chrome.exe'")) {
      const lines = state.processes.map(
        (p) =>
          p.pid +
          '\t1\t' +
          (p.main ? '1' : '0') +
          '\t' +
          (p.created ?? '133000000000000000') +
          '\t' +
          (p.other ? '0' : '1'),
      );
      return { ok: true, stdout: lines.join('\r\n') };
    }
    const byPid = /ProcessId=(\d+)/.exec(script);
    if (byPid) {
      if (options.failPidQuery) return { ok: false, stdout: '' };
      const hit = state.processes.find((p) => String(p.pid) === byPid[1]);
      return {
        ok: true,
        stdout: hit
          ? (hit.name ?? 'chrome.exe') + '\t' + (hit.created ?? '133000000000000000')
          : '',
      };
    }
    return { ok: false, stdout: '' };
  };
  return { state, run };
}

function controller(dir, run, extra = {}) {
  return createBrowserController({
    stateDir: dir,
    platform: 'win32',
    env: { GEMINI_CHROME_PATH: CHROME },
    // 标记文件走真磁盘，Chrome 路径按假的装法；exists 是注入进去的那份，单测能整体换掉。
    exists: (path) => path === CHROME || existsSync(path),
    run,
    wait: async () => undefined,
    ...extra,
  });
}

describe('后台开 Chrome：命令行', () => {
  it('找 Chrome：先认 GEMINI_CHROME_PATH，再按三个常见安装位置找，都没有回空串', () => {
    expect(
      findChromePath(
        { GEMINI_CHROME_PATH: 'D:\\自装\\chrome.exe' },
        (p) => p === 'D:\\自装\\chrome.exe',
      ),
    ).toBe('D:\\自装\\chrome.exe');
    const local = join(
      'C:\\Users\\某人\\AppData\\Local',
      'Google',
      'Chrome',
      'Application',
      'chrome.exe',
    );
    expect(
      findChromePath({ LOCALAPPDATA: 'C:\\Users\\某人\\AppData\\Local' }, (p) => p === local),
    ).toBe(local);
    expect(findChromePath({}, () => false)).toBe('');
  });

  it('起 Chrome 的脚本：窗口最小化且不抢焦点（样式 7），带后台不限速的开关，路径里的单引号写两遍', () => {
    expect(MINIMIZED_NO_ACTIVATE).toBe(7);
    const script = launchScript("C:\\It's\\chrome.exe");
    expect(script).toContain('New-Object -ComObject WScript.Shell');
    expect(script).toContain(', 7, $false)');
    expect(script).toContain("'\"C:\\It''s\\chrome.exe\"");
    for (const flag of CHROME_BACKGROUND_FLAGS) expect(script).toContain(flag);
    expect(chromeCommandLine(CHROME, ['--a', RELOAD_PAGE])).toBe(
      '"' + CHROME + '" --a ' + RELOAD_PAGE,
    );
  });
});

describe('后台开 Chrome：开和关', () => {
  it('不是 Windows：不开，照旧报扩展没连上', async () => {
    const fake = fakeRun([]);
    const browser = controller(temp(), fake.run, { platform: 'linux' });
    expect(await browser.ensureOpen()).toEqual({ launched: false, error: '' });
    expect(fake.state.calls).toEqual([]);
  });

  it('已经有 Chrome 在跑：不再起（再起会在已开的 Chrome 里弹窗口抢前台）', async () => {
    const fake = fakeRun([{ pid: 11, main: true }]);
    const dir = temp();
    const browser = controller(dir, fake.run);
    expect(await browser.ensureOpen({ startUrl: RELOAD_PAGE })).toEqual({ launched: false });
    expect(fake.state.calls.some((c) => c.script.includes('WScript.Shell'))).toBe(false);
    expect(existsSync(join(dir, BROWSER_MARK_FILE))).toBe(false);
  });

  it('没在跑：后台起一个，起始页只认本扩展的页，记下主进程号和创建时间', async () => {
    const rendererCreated = freshCreated();
    const mainCreated = freshCreated();
    const fake = fakeRun(
      [],
      [
        { pid: 21, main: false, created: rendererCreated },
        { pid: 20, main: true, created: mainCreated },
      ],
    );
    const dir = temp();
    const browser = controller(dir, fake.run);
    expect(await browser.ensureOpen({ startUrl: RELOAD_PAGE })).toEqual({ launched: true });
    const launch = fake.state.calls.find((c) => c.script.includes('WScript.Shell'));
    expect(launch.script).toContain(RELOAD_PAGE);
    const mark = JSON.parse(readFileSync(join(dir, BROWSER_MARK_FILE), 'utf8'));
    expect(mark).toMatchObject({ pid: 20, created: mainCreated });
    expect(browser.markedSync()).toBe(true);
    // 写标记走临时文件，收尾不留 .tmp。
    expect(existsSync(join(dir, BROWSER_MARK_FILE) + '.tmp')).toBe(false);

    // 起始页不是本扩展的页（比如别处传进来的网址）：不带。
    const other = fakeRun([], [{ pid: 30, main: true }]);
    await controller(temp(), other.run).ensureOpen({ startUrl: 'https://example.com/' });
    expect(other.state.calls.find((c) => c.script.includes('WScript.Shell')).script).not.toContain(
      'example.com',
    );
  });

  it('没找到 Chrome：说清怎么办，不起', async () => {
    const fake = fakeRun([]);
    const browser = controller(temp(), fake.run, { env: {}, exists: () => false });
    const out = await browser.ensureOpen();
    expect(out.launched).toBe(false);
    expect(out.error).toContain('没找到 Chrome');
  });

  it('认是不是风起的：进程号和创建时间都对上才算；进程号被别的程序重用了就不算，顺手删标记', async () => {
    const dir = temp();
    writeFileSync(join(dir, BROWSER_MARK_FILE), JSON.stringify({ pid: 40, created: '133400' }));
    const same = fakeRun([{ pid: 40, main: true, created: '133400' }]);
    expect(await controller(dir, same.run).isOurs()).toBe(true);

    const reused = fakeRun([{ pid: 40, main: true, created: '133999' }]);
    expect(await controller(dir, reused.run).isOurs()).toBe(false);
    expect(existsSync(join(dir, BROWSER_MARK_FILE))).toBe(false);

    writeFileSync(join(dir, BROWSER_MARK_FILE), JSON.stringify({ pid: 41, created: '133410' }));
    const notChrome = fakeRun([{ pid: 41, main: true, created: '133410', name: 'notepad.exe' }]);
    expect(await controller(dir, notChrome.run).isOurs()).toBe(false);
  });

  it('关：进程自己退了就删标记；一直不退按窗口发关闭（不强杀），退了再删标记', async () => {
    const dir = temp();
    writeFileSync(join(dir, BROWSER_MARK_FILE), JSON.stringify({ pid: 50, created: '133500' }));
    const gone = fakeRun([]);
    expect(await controller(dir, gone.run).ensureClosed()).toBe(true);
    expect(existsSync(join(dir, BROWSER_MARK_FILE))).toBe(false);

    writeFileSync(join(dir, BROWSER_MARK_FILE), JSON.stringify({ pid: 51, created: '133510' }));
    const stuck = fakeRun([{ pid: 51, main: true, created: '133510' }]);
    expect(await controller(dir, stuck.run).ensureClosed()).toBe(true);
    const kill = stuck.state.calls.find((c) => c.file === 'taskkill.exe');
    expect(kill.args).toEqual(['/PID', '51', '/T']);
    expect(existsSync(join(dir, BROWSER_MARK_FILE))).toBe(false);
  });
});

describe('后台开 Chrome：不认错用户的 Chrome', () => {
  it('起的那一刻用户正好也开了 Chrome：只认这次新起来的主进程，不记用户的', async () => {
    // 起之前列表是空的（用户的 Chrome 还没出来），起完先看到用户那个（创建时间早于这次起），再看到风的。
    const fake = fakeRun(
      [],
      [
        { pid: 11, main: true, created: fileTime(Date.now() - 3_600_000) },
        { pid: 20, main: true, created: freshCreated() },
      ],
    );
    const dir = temp();
    expect(await controller(dir, fake.run).ensureOpen()).toEqual({ launched: true });
    expect(JSON.parse(readFileSync(join(dir, BROWSER_MARK_FILE), 'utf8')).pid).toBe(20);

    // 起完只出来用户那个：一个标记都不写（宁可不关，不误关）。
    const onlyUser = fakeRun([], [{ pid: 12, main: true, created: fileTime(Date.now() - 60_000) }]);
    const other = temp();
    expect(await controller(other, onlyUser.run).ensureOpen()).toEqual({ launched: true });
    expect(existsSync(join(other, BROWSER_MARK_FILE))).toBe(false);
  });

  it('起完没找到这次新起的主进程：不写标记', async () => {
    const fake = fakeRun([], []);
    const dir = temp();
    const browser = controller(dir, fake.run);
    expect(await browser.ensureOpen()).toEqual({ launched: true });
    expect(existsSync(join(dir, BROWSER_MARK_FILE))).toBe(false);
    expect(browser.markedSync()).toBe(false);
  });

  it('别的 Windows 账户开着 Chrome：不算已有，照常起；也不把那个进程记成风起的', async () => {
    const fake = fakeRun(
      [{ pid: 11, main: true, other: true }],
      [
        { pid: 11, main: true, other: true, created: freshCreated() },
        { pid: 20, main: true, created: freshCreated() },
      ],
    );
    const dir = temp();
    expect(await controller(dir, fake.run).ensureOpen()).toEqual({ launched: true });
    expect(fake.state.calls.some((c) => c.script.includes('WScript.Shell'))).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, BROWSER_MARK_FILE), 'utf8')).pid).toBe(20);
  });

  it('创建时间缺了：认不准就不当风起的，不写标记、也不结束进程', async () => {
    const fake = fakeRun([], [{ pid: 20, main: true, created: '' }]);
    const dir = temp();
    expect(await controller(dir, fake.run).ensureOpen()).toEqual({ launched: true });
    expect(existsSync(join(dir, BROWSER_MARK_FILE))).toBe(false);

    // 老标记里没创建时间：不算风起的，但也不拿它去结束进程。
    writeFileSync(join(dir, BROWSER_MARK_FILE), JSON.stringify({ pid: 20, created: '' }));
    const alive = fakeRun([{ pid: 20, main: true, created: '' }]);
    const browser = controller(dir, alive.run);
    expect(await browser.isOurs()).toBe(false);
    // isOurs 顺手把认不准的标记删了：重新放一份，确认关的时候也不拿它去结束进程。
    writeFileSync(join(dir, BROWSER_MARK_FILE), JSON.stringify({ pid: 20, created: '' }));
    expect(await browser.ensureClosed()).toBe(true);
    expect(alive.state.calls.some((c) => c.file === 'taskkill.exe')).toBe(false);
  });

  it('查不准进程还活没活着：不结束进程，标记留着下次再关', async () => {
    const dir = temp();
    const created = fileTime();
    writeFileSync(join(dir, BROWSER_MARK_FILE), JSON.stringify({ pid: 51, created }));
    const fake = fakeRun([{ pid: 51, main: true, created }], [], { failPidQuery: true });
    const browser = controller(dir, fake.run);
    expect(await browser.isOurs()).toBe(true); // 查不出来按还活着算，别把标记删了
    expect(await browser.ensureClosed()).toBe(false);
    expect(fake.state.calls.some((c) => c.file === 'taskkill.exe')).toBe(false);
    expect(existsSync(join(dir, BROWSER_MARK_FILE))).toBe(true);
  });

  it('标记文件坏了（写到一半之类）：不抛，当没有标记', async () => {
    const dir = temp();
    writeFileSync(join(dir, BROWSER_MARK_FILE), '{"pid":40,');
    const browser = controller(dir, fakeRun([]).run);
    expect(browser.markedSync()).toBe(false);
    expect(await browser.isOurs()).toBe(false);
    expect(await browser.ensureClosed()).toBe(true);
  });

  it('标记在不在用注入的 exists 判断，不绕过假文件系统去查真磁盘', async () => {
    const dir = temp();
    writeFileSync(join(dir, BROWSER_MARK_FILE), JSON.stringify({ pid: 60, created: fileTime() }));
    const browser = controller(dir, fakeRun([{ pid: 60, main: true, created: fileTime() }]).run, {
      exists: (path) => path === CHROME,
    });
    expect(browser.markedSync()).toBe(false);
    expect(await browser.isOurs()).toBe(false);
  });

  it('写标记先写临时文件再改名：改名没成旧标记原样还在，不留半截', async () => {
    const dir = temp();
    const oldMark = JSON.stringify({ pid: 30, created: fileTime() });
    writeFileSync(join(dir, BROWSER_MARK_FILE), oldMark);
    const renames = [];
    const browser = controller(dir, fakeRun([], [{ pid: 20, main: true }]).run, {
      rename: (from, to) => {
        renames.push([from, to]);
        throw new Error('改名没成');
      },
    });
    expect(await browser.ensureOpen()).toEqual({ launched: true });
    expect(renames).toEqual([
      [join(dir, BROWSER_MARK_FILE) + '.tmp', join(dir, BROWSER_MARK_FILE)],
    ]);
    expect(readFileSync(join(dir, BROWSER_MARK_FILE), 'utf8')).toBe(oldMark);
    expect(existsSync(join(dir, BROWSER_MARK_FILE) + '.tmp')).toBe(false);
    expect(browser.markedSync()).toBe(true);
  });
});

describe('列 Chrome 进程时认得出是不是当前账户的', () => {
  it('属主用 Invoke-CimMethod 问：Get-CimInstance 的对象没有 GetOwner()，调了属主恒为空', async () => {
    let script = '';
    await listChromeProcesses(async (_file, args) => {
      script = String(args[args.length - 1]);
      return { ok: true, stdout: '' };
    });
    expect(script).toContain('Invoke-CimMethod -InputObject $_ -MethodName GetOwner');
    expect(script).not.toContain('$_.GetOwner()');
  });

  it.runIf(process.platform === 'win32')(
    '真跑同一段 PowerShell：当前账户起的进程认成 mine（拿 node.exe 代替 chrome.exe）',
    async () => {
      let script = '';
      await listChromeProcesses(async (_file, args) => {
        script = String(args[args.length - 1]);
        return { ok: true, stdout: '' };
      });
      const rows = await listChromeProcesses((file, args) =>
        runFile(
          file,
          args.map((arg) =>
            arg === script ? script.replace("Name='chrome.exe'", "Name='node.exe'") : arg,
          ),
          60_000,
        ),
      );
      const self = rows?.find((row) => row.pid === process.pid);
      expect(self?.mine).toBe(true);
    },
    90_000,
  );
});
