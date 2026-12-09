/*
 * 后台开关 Chrome（browser.mjs）：PowerShell、tasklist 这些外部命令全换成假的，不碰真浏览器。
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BROWSER_MARK_FILE,
  CHROME_BACKGROUND_FLAGS,
  MINIMIZED_NO_ACTIVATE,
  chromeCommandLine,
  createBrowserController,
  findChromePath,
  launchScript,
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

/**
 * 假的外部命令：processes 是现在有哪些 chrome.exe（[{ pid, main, created, name }]），
 * 起 Chrome 时按 afterLaunch 换成新的一批；calls 记下每次调用。
 */
function fakeRun(initial, afterLaunch = []) {
  const state = { processes: initial, calls: [] };
  const run = async (file, args) => {
    const script = String(args[args.length - 1] ?? '');
    state.calls.push({ file, args, script });
    if (file === 'taskkill.exe') {
      state.processes = [];
      return { ok: true, stdout: '' };
    }
    if (script.includes('WScript.Shell')) {
      state.processes = afterLaunch;
      return { ok: true, stdout: '' };
    }
    if (script.includes("Name='chrome.exe'")) {
      const lines = state.processes.map(
        (p) => p.pid + '\t1\t' + (p.main ? '1' : '0') + '\t' + (p.created ?? '133000000000000000'),
      );
      return { ok: true, stdout: lines.join('\r\n') };
    }
    const byPid = /ProcessId=(\d+)/.exec(script);
    if (byPid) {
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
    exists: (path) => path === CHROME,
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
    const fake = fakeRun(
      [],
      [
        { pid: 21, main: false, created: '133111' },
        { pid: 20, main: true, created: '133222' },
      ],
    );
    const dir = temp();
    const browser = controller(dir, fake.run);
    expect(await browser.ensureOpen({ startUrl: RELOAD_PAGE })).toEqual({ launched: true });
    const launch = fake.state.calls.find((c) => c.script.includes('WScript.Shell'));
    expect(launch.script).toContain(RELOAD_PAGE);
    const mark = JSON.parse(readFileSync(join(dir, BROWSER_MARK_FILE), 'utf8'));
    expect(mark).toMatchObject({ pid: 20, created: '133222' });
    expect(browser.markedSync()).toBe(true);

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
