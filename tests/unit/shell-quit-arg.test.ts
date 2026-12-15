import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// 换版时旧版只在后台跑（窗口关着）：启动器发的 WM_CLOSE 没有窗口可收，2026-12-09 01:30 的
// %TEMP%\风启动器.log 里连着 5 行「还在等旧版退：pid … 风 没窗口」，然后「旧版 90 秒没退，超时强杀」。
// 现在同一步再起一次 程序\风.exe --退出，外壳认出这个参数就走「彻底退出（后台一起停）」那条路自己退。
// 两边是隔着进程的两个程序，只能对源码里这条通道本身下断言：参数串、认它的分支、起它的那一刻。
const SOURCE_ROOT = join(__dirname, '..', '..');
const SHELL_MAIN = readFileSync(join(SOURCE_ROOT, 'apps', 'shell', 'main.ts'), 'utf8');
const LAUNCHER = readFileSync(join(SOURCE_ROOT, 'apps', '启动器', '启动器.cs'), 'utf8');

/** 外壳里的常数值：const NAME = '…'。 */
function shellConstant(name: string): string | null {
  return new RegExp(`const ${name} = '([^']+)';`, 'u').exec(SHELL_MAIN)?.[1] ?? null;
}

/** 启动器里的常数值：private const string NAME = "…";（C# 5 写法，只能双引号）。 */
function launcherConstant(name: string): string | null {
  return new RegExp(`const string ${name} = "([^"]+)";`, 'u').exec(LAUNCHER)?.[1] ?? null;
}

/** 取 start 到下一个 end 之间那一段；任一处找不到就给空串，断言会当场变红。 */
function between(text: string, start: string, end: string): string {
  const at = text.indexOf(start);
  if (at < 0) return '';
  const stop = text.indexOf(end, at + start.length);
  return stop < 0 ? '' : text.slice(at, stop);
}

describe('换版时请旧版退出（--退出）', () => {
  it('启动器起的参数和外壳认的参数是同一个串', () => {
    expect(shellConstant('QUIT_ARG')).toBe('--退出');
    // 两边写岔一个字，请求就落空、又回到等满时限强杀。
    expect(launcherConstant('QuitArg')).toBe(shellConstant('QUIT_ARG'));
  });

  it('风开着时带 --退出 起来：走自己的退出路径，不把窗口叫出来', () => {
    const handler = between(SHELL_MAIN, "app.on('second-instance'", "app.setPath('sessionData'");
    expect(handler).toContain('argv.includes(QUIT_ARG)');
    // 认出 --退出 就地 return，不会落到下面把窗口恢复到前面那一步。
    const quitBranch = between(
      handler,
      'argv.includes(QUIT_ARG)',
      'if (argv.includes(UPDATE_ARG))',
    );
    expect(quitBranch).toContain('quitApp()');
    expect(quitBranch).toContain('return;');
    expect(quitBranch).not.toContain('restoreExistingWindow');
    // 先认 --退出 再认 --更新：旧版只在后台跑时，光有 --更新 那一支是退不掉的。
    expect(handler.indexOf('argv.includes(QUIT_ARG)')).toBeLessThan(
      handler.indexOf('argv.includes(UPDATE_ARG)'),
    );
  });

  it('风没开着时带 --退出 起来：有活着的同程序根后台先请它收手、等它退，再退自己', () => {
    const guard = between(
      SHELL_MAIN,
      'if (process.argv.includes(QUIT_ARG))',
      "app.setPath('sessionData'",
    );
    expect(guard).toContain('void quitResidualBaseThenExit()');
    // 不再第一实例就地 app.exit(0)：那样只有窗口壳没起来，残留后台照旧在跑。
    expect(guard).not.toContain('app.exit(0)');
    const helper = between(
      SHELL_MAIN,
      'async function quitResidualBaseThenExit(',
      "app.on('second-instance'",
    );
    // 只请这一份程序留下的后台：版本/程序根对不上就不管，免得误退别的风。
    expect(helper).toContain('matchRunningBase(dataDirs.cache, { programRoot })');
    expect(helper).toContain("if (found.kind !== 'usable') return;");
    expect(helper).toContain('/shutdown/prepare');
    expect(helper).toContain('AbortSignal.timeout(');
    expect(helper).toContain('retireRunningBase(');
    expect(helper).toContain('app.exit(0)');
    expect(helper.indexOf('/shutdown/prepare')).toBeLessThan(helper.indexOf('retireRunningBase('));
    expect(helper.indexOf('retireRunningBase(')).toBeLessThan(helper.indexOf('app.exit(0)'));
    // 到点照退，不在 Windows 上用 SIGTERM 强杀正在落盘的后台。
    expect(helper).toContain('signal: () => undefined');
  });

  it('启动器在发 WM_CLOSE 的同一步起一次 风.exe --退出：隐藏窗口、不等它', () => {
    const stop = between(LAUNCHER, 'private static void RequestNormalStop()', '// 超时强杀');
    // 发完关停消息就请它退出，两步在同一次请求里，不等下一个 10 秒的「还在等旧版退」。
    expect(stop).toContain('AskShellToQuit();');
    const ask = between(LAUNCHER, 'private static void AskShellToQuit()', '// 超时强杀');
    expect(ask).toContain('Path.Combine(ProgramDir(), MainExeName)');
    expect(ask).toContain('new ProcessStartInfo(exe, QuitArg)');
    // 桌面程序：不让它闪黑框，也不留在原地等（它只是把请求交给开着的那份）。
    expect(ask).toContain('CreateNoWindow = true');
    expect(ask).toContain('UseShellExecute = false');
    expect(ask).not.toContain('WaitForExit');
  });

  it('原来那条等待和强杀兜底还留着', () => {
    // 新通道没成（旧版太老不认这个参数、起不来）时照旧等满时限再强杀，兜底不能跟着删掉。
    expect(LAUNCHER).toContain('WaitAllExit(ProgramDir(), waitSeconds, true)');
    expect(LAUNCHER).toContain('超时强杀');
  });
});
