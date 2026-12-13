import { execFile, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PORTABLE_LAYOUT } from '../../apps/shell/src/portable-layout';
import {
  buildLauncher,
  compileCSharp,
  findCsc,
  LAUNCHER_MAX_BYTES,
  LAUNCHER_SOURCE,
} from '../../scripts/build-launcher.mjs';

// 启动器只在 Windows 上编得出来：别的系统整组跳过。
const csc = process.platform === 'win32' ? findCsc() : null;
const SOURCE_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const L = PORTABLE_LAYOUT;

// 假的「风」：照自己文件夹里的 mode.txt 行事。ok 见到 --更新完成 就写「启动成功」；crash 一起来就退出；hang 卡住不写。
// spawn 带起一个站在自己文件夹里的 cmd 子进程，等测试写「让风退出.txt」再退，模拟风留下的脚本；子进程号写进「子进程.txt」。
// 脚本的输出另开管道：起它的那条 execFile 管道不能被它占着，否则测试要等脚本自己退才拿得到启动器的退出码。
// 每次被起都在「启动记录.txt」记一行「起:参数」，没带参数也有一行；测试看哪一版被起了、带了什么参数。
const FAKE_APP = `using System; using System.Diagnostics; using System.IO; using System.Reflection; using System.Runtime.InteropServices; using System.Security.Principal; using System.Threading;
static class FakeFeng {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Auto)]
  struct TRUSTEE {
    public IntPtr pMultipleTrustee;
    public int MultipleTrusteeOperation;
    public int TrusteeForm;
    public int TrusteeType;
    public IntPtr ptstrName;
  }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Auto)]
  struct EXPLICIT_ACCESS {
    public uint grfAccessPermissions;
    public uint grfAccessMode;
    public uint grfInheritance;
    public TRUSTEE trustee;
  }
  [DllImport("advapi32.dll", CharSet = CharSet.Auto, SetLastError = true)]
  static extern bool ConvertStringSidToSid(string s, out IntPtr sid);
  [DllImport("advapi32.dll", CharSet = CharSet.Auto, SetLastError = true)]
  static extern int SetEntriesInAcl(int n, EXPLICIT_ACCESS[] entries, IntPtr oldAcl, out IntPtr acl);
  [DllImport("advapi32.dll", SetLastError = true)]
  static extern uint SetSecurityInfo(IntPtr h, int type, int info, IntPtr owner, IntPtr group, IntPtr dacl, IntPtr sacl);
  [DllImport("kernel32.dll")]
  static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32.dll")]
  static extern IntPtr LocalFree(IntPtr h);

  static void RefuseTerminate(string dir) {
    IntPtr everyone;
    ConvertStringSidToSid("S-1-1-0", out everyone);
    EXPLICIT_ACCESS[] list = new EXPLICIT_ACCESS[2];
    list[0].grfAccessPermissions = 0x0001;
    list[0].grfAccessMode = 3;
    list[0].trustee.TrusteeForm = 0;
    list[0].trustee.TrusteeType = 2;
    list[0].trustee.ptstrName = everyone;
    list[1].grfAccessPermissions = 0x0410;
    list[1].grfAccessMode = 1;
    list[1].trustee.TrusteeForm = 0;
    list[1].trustee.TrusteeType = 2;
    list[1].trustee.ptstrName = everyone;
    IntPtr acl;
    int rc = SetEntriesInAcl(2, list, IntPtr.Zero, out acl);
    if (rc != 0) {
      File.WriteAllText(Path.Combine(dir, "锁结果.txt"), "acl:" + rc);
      return;
    }
    uint rcSet = SetSecurityInfo(GetCurrentProcess(), 6, 0x4, IntPtr.Zero, IntPtr.Zero, acl, IntPtr.Zero);
    LocalFree(acl);
    File.WriteAllText(Path.Combine(dir, "锁结果.txt"), rcSet == 0 ? "ok" : "set:" + rcSet);
  }

  // 硬上限：同名进程（假风都叫「风」）已经有这么多就不再起，防谁失手无限起假风把内存吃光（2026-12-09 撞过一次）。
  // 按现存进程数算，不用具名信号量：被强杀的进程不会还信号量的数，会越用越少。
  const int MaxAlive = 40;

  static int Main(string[] args) {
    try {
      if (Process.GetProcessesByName(Process.GetCurrentProcess().ProcessName).Length > MaxAlive) return 0;
      return Run(args);
    } catch (Exception) {
      // 出错只回非零码，不抛未处理异常，免得每次都触发系统错误报告。
      return 9;
    }
  }

  // 记一行启动记录：别的假风同时在写会撞上占用，重试几次，还不行就不记了，不崩。
  static void Note(string dir, string line) {
    for (int i = 0; i < 10; i++) {
      try { File.AppendAllText(Path.Combine(dir, "启动记录.txt"), line); return; }
      catch (IOException) { Thread.Sleep(30); }
    }
  }

  static int Run(string[] args) {
    string dir = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
    string modeFile = Path.Combine(dir, "mode.txt");
    string mode = File.Exists(modeFile) ? File.ReadAllText(modeFile).Trim() : "ok";
    Note(dir, "起:" + string.Join(" ", args) + "\\n");
    if (Array.IndexOf(args, "--停留") >= 0) { Thread.Sleep(10000); return 0; }
    if (Array.IndexOf(args, "--锁定") >= 0) {
      string target = args.Length > 1 ? args[1] : dir;
      File.WriteAllText(Path.Combine(target, "锁住的进程.txt"), Process.GetCurrentProcess().Id.ToString());
      RefuseTerminate(target);
      string unlock = Path.Combine(target, "让风解锁.txt");
      for (int i = 0; i < 600 && !File.Exists(unlock); i++) Thread.Sleep(100);
      return 0;
    }
    if (mode == "crash") return 3;
    if (mode == "hang") { Thread.Sleep(60000); return 0; }
    if (mode == "spawn") {
      ProcessStartInfo info = new ProcessStartInfo("cmd.exe", "/c ping -n 60 127.0.0.1 > nul");
      info.WorkingDirectory = dir; info.UseShellExecute = false; info.CreateNoWindow = true;
      info.RedirectStandardOutput = true; info.RedirectStandardError = true;
      Process child = Process.Start(info);
      File.WriteAllText(Path.Combine(dir, "子进程.txt"), child.Id.ToString());
      // 风要活到启动器把「程序」里自己这一棵树记下来（记完才写「开始换版本」），测试放行才退；最多等 20 秒。
      string go = Path.Combine(dir, "让风退出.txt");
      for (int i = 0; i < 200 && !File.Exists(go); i++) Thread.Sleep(100);
      return 0;
    }
    if (mode == "spawnLocked") {
      string helper = args.Length > 0 ? args[0] : Assembly.GetExecutingAssembly().Location;
      ProcessStartInfo info = new ProcessStartInfo(helper, "--锁定 " + dir);
      info.WorkingDirectory = dir; info.UseShellExecute = false; info.CreateNoWindow = true;
      info.RedirectStandardOutput = true; info.RedirectStandardError = true;
      Process child = Process.Start(info);
      string go = Path.Combine(dir, "让风退出.txt");
      for (int i = 0; i < 200 && !File.Exists(go); i++) Thread.Sleep(100);
      return 0;
    }
    if (mode == "markerThenCrash") { File.WriteAllText(Path.Combine(dir, ".启动成功"), "ok"); Thread.Sleep(800); return 3; }
    if (Array.IndexOf(args, "--更新完成") >= 0) { Thread.Sleep(200); File.WriteAllText(Path.Combine(dir, ".启动成功"), "ok"); }
    Thread.Sleep(1500);
    return 0;
  }
}`;

let work = '';
// 整个测试组的临时目录：起启动器时把 TEMP、TMP 都指到这里，启动器的 Path.GetTempPath() 就落到「组目录」，
// 它写的「风启动器.log」跟着进组目录，不再往用户真实的 %TEMP% 里写测试行（真正换版的那些行要和测试行分得开）。
let group = '';
let launcherExe = '';
let fakeExe = '';
const roots: string[] = [];
const running: number[] = [];
// 测试里自己起的「不断补残留」进程：收尾最先结束它，再清别的，免得一边清一边补。
const respawners: number[] = [];

function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'pa-unit-launcher-'));
  roots.push(root);
  copyFileSync(launcherExe, join(root, L.launcher));
  return root;
}

const BUILT_AT = '2026-11-29T10:00:00.000Z';

type FakeMode = 'ok' | 'crash' | 'hang' | 'spawn' | 'markerThenCrash';

function program(root: string, dir: string, version: string, mode: FakeMode) {
  const folder = join(root, dir);
  mkdirSync(folder, { recursive: true });
  copyFileSync(fakeExe, join(folder, L.mainExe));
  writeFileSync(join(folder, 'mode.txt'), mode);
  writeFileSync(
    join(folder, L.versionFile),
    JSON.stringify({ product: '风', version, builtAt: BUILT_AT, commit: '', dirty: false }),
  );
  return folder;
}

interface LauncherResult {
  kind: string;
  from: string;
  to: string;
  toBuiltAt: string;
  reason: string;
}

function resultIn(folder: string): LauncherResult {
  return JSON.parse(readFileSync(join(folder, L.resultFile), 'utf8')) as LauncherResult;
}

// 后台写的地址文件：数据文件夹\运行\基座地址.json，字段和基座写下去的那份一致。
function writeAddress(root: string, port: number, token: string, pid: number): void {
  const dir = join(root, L.dataDir, '运行');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, '基座地址.json'),
    JSON.stringify({
      port,
      token,
      pid,
      version: '1.0.0',
      programRoot: join(root, L.programDir).replace(/\\/g, '/'),
      startedAt: new Date().toISOString(),
    }),
  );
}

// 用户真实的这份日志：测试跑前跑后它的字节数都不能变。
const REAL_LOG_FILE = join(tmpdir(), '风启动器.log');

function sizeOf(file: string): number | null {
  try {
    return statSync(file).size;
  } catch {
    return null;
  }
}

// 启动器自己那份日志：和它认的 Path.GetTempPath() 一样取 TEMP、TMP（都没设时才是 TMPDIR、/tmp 这些）。
function launcherLogFile(): string {
  return join(process.env['TEMP'] ?? process.env['TMP'] ?? tmpdir(), '风启动器.log');
}

// 起的时候定一次：下面起启动器、读日志都用这一份。
let LOG_FILE = launcherLogFile();
// 跑之前用户那份日志多大（没有就是 null）：跑完要一样，测试行一行都不能落进去。
const REAL_SIZE_BEFORE = sizeOf(REAL_LOG_FILE);

function logSize(): number {
  try {
    return statSync(LOG_FILE).size;
  } catch {
    return 0;
  }
}

function logSince(from: number): string {
  try {
    return readFileSync(LOG_FILE).subarray(from).toString('utf8');
  } catch {
    return '';
  }
}

/** 起一个假的后台：照 respond 回话，记下收到的每个请求。 */
async function fakeBase(respond: (token: string) => { status: number; body: string }) {
  const hits: { method: string; url: string; token: string }[] = [];
  const server = createServer((request, response) => {
    const token = String(request.headers['x-assistant-token'] ?? '');
    hits.push({ method: request.method ?? '', url: request.url ?? '', token });
    const answer = respond(token);
    response.writeHead(answer.status, { 'content-type': 'application/json; charset=utf-8' });
    response.end(answer.body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    hits,
    port: (server.address() as AddressInfo).port,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function stage(root: string, version: string, mode: FakeMode) {
  const folder = program(root, L.stagedDir, version, mode);
  writeFileSync(join(folder, L.readyMarker), JSON.stringify({ version }));
  return folder;
}

function runLauncher(root: string, args: string[], env: Record<string, string> = {}) {
  return new Promise<number>((resolve, reject) => {
    const child = execFile(
      join(root, L.launcher),
      args,
      { env: { ...process.env, FENG_LAUNCHER_NO_DIALOG: '1', ...env }, timeout: 120_000 },
      (error) => {
        // 启动器退出码非 0 也会进 error；只有起不来（没有退出码）才算出错。
        if (error !== null && typeof (error as { code?: unknown }).code !== 'number') {
          reject(new Error(`启动器没跑起来：${error.message}`, { cause: error }));
        } else {
          resolve(child.exitCode ?? 0);
        }
      },
    );
  });
}

function versionIn(folder: string): string {
  return (JSON.parse(readFileSync(join(folder, L.versionFile), 'utf8')) as { version: string })
    .version;
}

async function waitFor(check: () => boolean, ms = 8000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('等不到预期的结果');
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function startsOf(folder: string): string[] {
  const file = join(folder, '启动记录.txt');
  return existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter((l) => l.startsWith('起:'))
        .map((l) => l.slice(2))
    : [];
}

function killUnder(root: string): Promise<void> {
  // 假程序最多活 60 秒；测试收尾时把还活着的按路径结束掉，免得删不掉临时目录。
  // 按目录名比对：临时目录报出来可能是 8.3 短路径（ADMINI~1），进程报的是长路径，整条比会对不上。
  const tag = `*\\${basename(root)}\\*`;
  return new Promise<void>((resolve) => {
    try {
      execFile(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          `Get-Process | Where-Object { $_.Path -and $_.Path -like '${tag}' } | Stop-Process -Force`,
        ],
        { windowsHide: true },
        () => resolve(),
      );
    } catch {
      // 收尾尽力而为
      resolve();
    }
  });
}

// 按进程树结束：风带起来的 cmd 底下还有 ping，只杀 cmd 的话 ping 还站在「程序」里，临时目录照样删不掉。
function killTree(pid: number): Promise<void> {
  return new Promise<void>((resolve) => {
    try {
      execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () =>
        resolve(),
      );
    } catch {
      resolve();
    }
  });
}

describe.skipIf(csc === null)('便携版启动器', () => {
  beforeAll(() => {
    group = mkdtempSync(join(tmpdir(), 'pa-unit-launcher-temp-'));
    process.env['TEMP'] = group;
    process.env['TMP'] = group;
    LOG_FILE = launcherLogFile();
    if (LOG_FILE !== join(group, '风启动器.log')) throw new Error('日志没跟着 TEMP、TMP 走');
    work = mkdtempSync(join(tmpdir(), 'pa-unit-launcher-build-'));
    launcherExe = buildLauncher({ out: join(work, '风.exe'), csc }).out;
    const fakeSource = join(work, 'FakeFeng.cs');
    writeFileSync(fakeSource, FAKE_APP, 'utf8');
    fakeExe = compileCSharp({ sources: [fakeSource], out: join(work, 'fake.exe'), csc });
  }, 60_000);

  afterEach(async () => {
    for (const pid of respawners.splice(0)) await killTree(pid);
    // 拒绝被结束的假进程（--锁定）只认「让风解锁.txt」：每个临时目录底下的文件夹都放一份，它看到就自己退。
    for (const root of roots) {
      for (const entry of existsSync(root) ? readdirSync(root, { withFileTypes: true }) : []) {
        if (!entry.isDirectory()) continue;
        try {
          writeFileSync(join(root, entry.name, '让风解锁.txt'), 'ok');
        } catch {
          // 收尾尽力而为
        }
      }
    }
    for (const pid of running.splice(0)) await killTree(pid);
    for (const root of roots) await killUnder(root);
    await new Promise((resolve) => setTimeout(resolve, 600));
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  });

  afterAll(() => {
    // 这一组起的启动器都把日志写进了组目录：日志跟着组目录一起清掉。
    if (existsSync(LOG_FILE)) expect(dirname(LOG_FILE)).toBe(group);
    if (work !== '')
      rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    if (group !== '')
      rmSync(group, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  it('测试不往用户真实的「风启动器.log」里写：它的字节数跑前跑后一样', () => {
    // 用户那份日志可能根本还没有（没换过版），那跑前跑后都得还是没有。
    expect(sizeOf(REAL_LOG_FILE)).toBe(REAL_SIZE_BEFORE);
    // 日志确实换到了组目录：这一组起的启动器写的行都落在那里，别处的行不会混进来。
    // 一份都没有时（编译工具没找到、整组跳过）组目录里不会多出日志，也照实对。
    expect(LOG_FILE).toBe(join(group, '风启动器.log'));
    expect(sizeOf(LOG_FILE) !== null).toBe(logSize() > 0);
  });

  it('启动器小于 1 MB，名字和程序这边认的一致', () => {
    expect(statSync(launcherExe).size).toBeLessThan(LAUNCHER_MAX_BYTES);
    const source = readFileSync(LAUNCHER_SOURCE, 'utf8');
    const constant = (name: string) =>
      new RegExp(`const string ${name} = "([^"]+)"`).exec(source)?.[1];
    expect(constant('ProgramDirName')).toBe(L.programDir);
    expect(constant('StagedDirName')).toBe(L.stagedDir);
    expect(constant('PreviousDirName')).toBe(L.previousDir);
    expect(constant('BrokenDirName')).toBe(L.brokenDir);
    expect(constant('MainExeName')).toBe(L.mainExe);
    expect(constant('VersionFile')).toBe(L.versionFile);
    expect(constant('ReadyMarker')).toBe(L.readyMarker);
    expect(constant('HealthyMarker')).toBe(L.healthyMarker);
    expect(constant('ResultFile')).toBe(L.resultFile);
    expect(constant('FinishUpdateArg')).toBe(L.finishArg);
    expect(constant('VerifyArg')).toBe(L.verifyArg);
  });

  it('平时带着参数起「程序」里的风，自己马上退出', async () => {
    const root = makeRoot();
    const current = program(root, L.programDir, '1.0.0', 'ok');
    expect(await runLauncher(root, ['--数据目录=D:\\带 空格\\数据'])).toBe(0);
    await waitFor(() => startsOf(current).length === 1);
    expect(startsOf(current)).toEqual(['--数据目录=D:\\带 空格\\数据']);
  });

  it('带 --更新 起启动器、已有备好的新版：换上后新版不带 --更新，只有 --更新完成', async () => {
    const root = makeRoot();
    program(root, L.programDir, '1.0.0', 'ok');
    stage(root, '2.0.0', 'ok');
    expect(await runLauncher(root, ['--更新', '--启动档=last-good', '--数据目录=D:\\数据'])).toBe(
      0,
    );
    const current = join(root, L.programDir);
    expect(versionIn(current)).toBe('2.0.0');
    await waitFor(() => startsOf(current).length === 1);
    // 换上的新版再带 --更新 起来就会重查一遍、查不到新版就退出，只剩后台。
    expect(startsOf(current)).toEqual(['--数据目录=D:\\数据 ' + L.verifyArg]);
  });

  it('新版起来了：整夹换上新版，旧版删掉，「启动成功」留着，不留结果文件', async () => {
    const root = makeRoot();
    program(root, L.programDir, '1.0.0', 'ok');
    stage(root, '2.0.0', 'ok');
    expect(await runLauncher(root, [L.finishArg])).toBe(0);
    expect(versionIn(join(root, L.programDir))).toBe('2.0.0');
    expect(existsSync(join(root, L.previousDir))).toBe(false);
    expect(existsSync(join(root, L.stagedDir))).toBe(false);
    expect(existsSync(join(root, L.programDir, L.readyMarker))).toBe(false);
    expect(existsSync(join(root, L.programDir, L.healthyMarker))).toBe(true);
    expect(existsSync(join(root, L.programDir, L.resultFile))).toBe(false);
    expect(startsOf(join(root, L.programDir))).toEqual([L.verifyArg]);
  });

  it('新版一起来就退出：换回旧版、写明原因、把旧版起起来', async () => {
    const root = makeRoot();
    program(root, L.programDir, '1.0.0', 'ok');
    stage(root, '2.0.0', 'crash');
    expect(await runLauncher(root, [L.finishArg])).toBe(1);
    const current = join(root, L.programDir);
    expect(versionIn(current)).toBe('1.0.0');
    const result = resultIn(current);
    expect(result).toMatchObject({
      kind: 'rolledBack',
      from: '1.0.0',
      to: '2.0.0',
      toBuiltAt: BUILT_AT,
    });
    expect(result.reason).toContain('一启动就退出');
    expect(existsSync(join(root, L.brokenDir))).toBe(false);
    expect(existsSync(join(root, L.previousDir))).toBe(false);
    await waitFor(() => startsOf(current).length === 1);
  });

  it('新版写下「启动成功」马上就崩：标记在也算失败，换回旧版', async () => {
    const root = makeRoot();
    program(root, L.programDir, '1.0.0', 'ok');
    stage(root, '2.0.0', 'markerThenCrash');
    expect(await runLauncher(root, [L.finishArg])).toBe(1);
    const current = join(root, L.programDir);
    // 进程退了就不再健康：换回旧版，坏新版删掉，「启动成功」不能留下来骗下一次启动。
    expect(versionIn(current)).toBe('1.0.0');
    const result = resultIn(current);
    expect(result.kind).toBe('rolledBack');
    expect(result.from).toBe('1.0.0');
    expect(result.to).toBe('2.0.0');
    expect(result.reason).toContain('退出码 3');
    expect(existsSync(join(current, L.healthyMarker))).toBe(false);
    expect(existsSync(join(root, L.previousDir))).toBe(false);
    expect(existsSync(join(root, L.brokenDir))).toBe(false);
    await waitFor(() => startsOf(current).length === 1);
  });

  it('新版卡住写不出「启动成功」：到点结束它、换回旧版', async () => {
    const root = makeRoot();
    program(root, L.programDir, '1.0.0', 'ok');
    stage(root, '2.0.0', 'hang');
    expect(await runLauncher(root, [L.finishArg], { FENG_LAUNCHER_HEALTH_SECONDS: '2' })).toBe(1);
    const current = join(root, L.programDir);
    expect(versionIn(current)).toBe('1.0.0');
    const result = resultIn(current);
    expect(result.kind).toBe('rolledBack');
    expect(result.reason).toContain('秒内没起来');
  });

  it('换到一半断电只剩「程序.旧」：先换回来，再接着把备好的新版换上', async () => {
    const root = makeRoot();
    program(root, L.previousDir, '1.0.0', 'ok');
    stage(root, '2.0.0', 'ok');
    expect(await runLauncher(root, [])).toBe(0);
    expect(versionIn(join(root, L.programDir))).toBe('2.0.0');
    expect(existsSync(join(root, L.previousDir))).toBe(false);
  });

  it('旧版还开着：请它收手，到点没退就超时强杀，照样换上新版', async () => {
    const root = makeRoot();
    const current = program(root, L.programDir, '1.0.0', 'hang');
    const child = spawn(join(current, L.mainExe), [], { detached: true, stdio: 'ignore' });
    if (child.pid !== undefined) running.push(child.pid);
    await waitFor(() => startsOf(current).length === 1);
    stage(root, '2.0.0', 'ok');
    const logFrom = logSize();
    expect(await runLauncher(root, [L.finishArg], { FENG_LAUNCHER_WAIT_SECONDS: '2' })).toBe(0);
    expect(versionIn(join(root, L.programDir))).toBe('2.0.0');
    expect(existsSync(join(root, L.stagedDir))).toBe(false);
    await waitFor(() => startsOf(join(root, L.programDir)).includes(L.verifyArg));
    // 强杀要留一行日志说清是超时强杀。
    expect(logSince(logFrom)).toContain('2 秒没退，超时强杀');
  });

  it('请旧版关停之后每 10 秒记一次还剩哪些风进程、有没有窗口', async () => {
    const root = makeRoot();
    const current = program(root, L.programDir, '1.0.0', 'hang');
    const child = spawn(join(current, L.mainExe), [], { detached: true, stdio: 'ignore' });
    if (child.pid !== undefined) running.push(child.pid);
    await waitFor(() => startsOf(current).length === 1);
    stage(root, '2.0.0', 'ok');
    const logFrom = logSize();
    expect(
      await runLauncher(root, [L.finishArg], {
        FENG_LAUNCHER_WAIT_SECONDS: '10',
        FENG_LAUNCHER_REPORT_SECONDS: '2',
      }),
    ).toBe(0);
    // 假风卡着不退、也没有窗口：等的时候隔一段记一行，点名 pid 和「没窗口」，下次看得出卡在没窗口的那一段。
    const lines = logSince(logFrom)
      .split('\n')
      .filter((line) => line.includes('还在等旧版退：'));
    expect(lines.length).toBeGreaterThanOrEqual(2);
    for (const line of lines) expect(line).toContain(`pid ${child.pid} 风 没窗口`);
    expect(versionIn(join(root, L.programDir))).toBe('2.0.0');
  });

  it('风带起来的脚本还站在「程序」里：先结束它，照样换上新版', async () => {
    const root = makeRoot();
    const current = program(root, L.programDir, '1.0.0', 'spawn');
    // 风自己带起一个继承「程序」当工作目录的 cmd，然后退；有它在，Windows 就不让给「程序」改名。
    const child = spawn(join(current, L.mainExe), [], { detached: true, stdio: 'ignore' });
    if (child.pid !== undefined) running.push(child.pid);
    await waitFor(() => existsSync(join(current, '子进程.txt')));
    const pid = Number(readFileSync(join(current, '子进程.txt'), 'utf8').trim());
    expect(pid).toBeGreaterThan(0);
    running.push(pid);
    await waitFor(() => alive(pid));
    stage(root, '2.0.0', 'ok');
    const logFrom = logSize();
    const launched = runLauncher(root, [L.finishArg], { FENG_LAUNCHER_WAIT_SECONDS: '20' });
    // 启动器一进来就先认下「程序」里风这一棵树，认完才写「开始换版本」；风要活到那之后才退，
    // 否则 cmd 认不出是风带起来的，会被当成外部程序占着「程序」，启动器不杀也不换。
    // 日志里写的是长路径，临时目录报出来可能是 8.3 短路径，按目录名认这一次的日志行。
    await waitFor(() => logSince(logFrom).includes(`${basename(root)}] 开始换版本`), 15_000);
    writeFileSync(join(current, '让风退出.txt'), 'ok');
    expect(await launched).toBe(0);
    expect(versionIn(join(root, L.programDir))).toBe('2.0.0');
    expect(existsSync(join(root, L.stagedDir))).toBe(false);
    expect(logSince(logFrom)).toContain('的工作目录就在「程序」里，先结束它');
    await waitFor(() => !alive(pid));
  });

  it('风树里的残留进程一直清不掉：5 秒到期直接 notSwapped，不再白等 30 秒挪文件夹', async () => {
    const root = makeRoot();
    const current = program(root, L.programDir, '1.0.0', 'spawn');
    const old = spawn(join(current, L.mainExe), [], { detached: true, stdio: 'ignore' });
    if (old.pid !== undefined) running.push(old.pid);
    await waitFor(() => existsSync(join(current, '子进程.txt')));
    const baitPid = Number(readFileSync(join(current, '子进程.txt'), 'utf8').trim());
    if (baitPid > 0) running.push(baitPid);
    // 启动器开始清残留后，这个外面的进程不断在「程序」里起新的停留进程，模拟一直清不掉的残留。
    const respawn = [
      "const { spawn } = require('node:child_process');",
      "const fs = require('node:fs');",
      `const exe = ${JSON.stringify(join(current, L.mainExe))};`,
      `const cwd = ${JSON.stringify(current)};`,
      `const start = ${JSON.stringify(join(current, '开始残留.txt'))};`,
      // 有上限：总共最多起 60 个、每 150 毫秒一个，起完或 15 秒到了自己退；假风自己也有同时最多 40 个的上限。
      'let made = 0;',
      'const one = () => {',
      '  if (made >= 60) process.exit(0);',
      '  made += 1;',
      "  try { spawn(exe, ['--停留'], { cwd, detached: true, stdio: 'ignore' }).unref(); } catch {}",
      '};',
      'setTimeout(() => process.exit(0), 15000);',
      'const timer = setInterval(() => {',
      '  if (!fs.existsSync(start)) return;',
      '  clearInterval(timer);',
      '  for (let i = 0; i < 5; i++) one();',
      '  setInterval(one, 150);',
      '}, 50);',
    ].join('\n');
    const respawner = spawn(process.execPath, ['-e', respawn], {
      detached: true,
      stdio: 'ignore',
    });
    if (respawner.pid !== undefined) respawners.push(respawner.pid);
    stage(root, '2.0.0', 'ok');
    const logFrom = logSize();
    const started = Date.now();
    const launched = runLauncher(root, [L.finishArg], {
      FENG_LAUNCHER_WAIT_SECONDS: '20',
      FENG_LAUNCHER_MOVE_SECONDS: '1',
    });
    await waitFor(() => logSince(logFrom).includes(basename(root) + '] 开始换版本'), 15_000);
    writeFileSync(join(current, '让风退出.txt'), 'ok');
    // 看到启动器开始结束第一个残留，再让外面的进程补新的；这样不会挡到前面等旧版退。
    await waitFor(() => logSince(logFrom).includes('pid ' + baitPid + ' '), 15_000);
    // 没换成会照旧起旧版：让它按普通的样子起。还按 spawn 起的话，它带的 ping 会继承启动器的输出管道活 60 秒，
    // 测试要一直等到 ping 退了才拿得到启动器的退出码。
    writeFileSync(join(current, 'mode.txt'), 'ok');
    writeFileSync(join(current, '开始残留.txt'), 'ok');
    expect(await launched).toBe(0);
    // 到 5 秒还有残留就直接算占用，不再进 Move 白等 30 秒。
    expect(Date.now() - started).toBeLessThan(15_000);
    const log = logSince(logFrom);
    expect(log).toContain('风自己的残留进程占着');
    expect(log).not.toContain('换文件夹没成');
    expect(versionIn(current)).toBe('1.0.0');
    expect(existsSync(join(root, L.stagedDir))).toBe(true);
    expect(resultIn(current).kind).toBe('notSwapped');
  }, 60_000);

  it('外部程序占着「程序」：不杀、不换、日志点名，照旧起旧版', async () => {
    const root = makeRoot();
    const current = program(root, L.programDir, '1.0.0', 'ok');
    stage(root, '2.0.0', 'ok');
    // 用户自己开的程序（Marvis 这类）把「程序」当工作目录：它不是风带起来的，不能动。
    const external = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], {
      cwd: current,
      detached: true,
      stdio: 'ignore',
    });
    const pid = external.pid ?? 0;
    if (pid !== 0) running.push(pid);
    await waitFor(() => pid !== 0 && alive(pid));
    const logFrom = logSize();
    expect(await runLauncher(root, [L.finishArg])).toBe(0);
    // 没杀：外部程序还活着。
    expect(alive(pid)).toBe(true);
    // 没换：还是旧版，备好的新版原地留着，下次接着换。
    expect(versionIn(current)).toBe('1.0.0');
    expect(existsSync(join(root, L.stagedDir))).toBe(true);
    expect(existsSync(join(root, L.previousDir))).toBe(false);
    // 日志点名，结果文件写同一句。
    const said = `「程序」被外部程序占着：node ${pid}`;
    expect(logSince(logFrom)).toContain(said);
    const result = resultIn(current);
    expect(result.kind).toBe('notSwapped');
    expect(result.reason).toBe(said);
    // 照旧把旧版起起来。
    await waitFor(() => startsOf(current).length === 1);
  });

  it('换版本前带令牌请后台收手：地址里的后台收到 /shutdown/prepare，再等它自己退', async () => {
    const root = makeRoot();
    const current = program(root, L.programDir, '1.0.0', 'hang');
    const child = spawn(join(current, L.mainExe), [], { detached: true, stdio: 'ignore' });
    if (child.pid !== undefined) running.push(child.pid);
    await waitFor(() => startsOf(current).length === 1);
    const base = await fakeBase(() => ({
      status: 200,
      body: JSON.stringify({ runningSessions: 2 }),
    }));
    try {
      writeAddress(root, base.port, 'token-A', child.pid ?? 0);
      stage(root, '2.0.0', 'ok');
      const logFrom = logSize();
      expect(await runLauncher(root, [L.finishArg], { FENG_LAUNCHER_WAIT_SECONDS: '2' })).toBe(0);
      expect(logSince(logFrom)).toContain('在跑的会话 2 个');
    } finally {
      await base.close();
    }
    expect(base.hits).toEqual([{ method: 'POST', url: '/shutdown/prepare', token: 'token-A' }]);
    expect(versionIn(join(root, L.programDir))).toBe('2.0.0');
  });

  it('地址里的令牌不对：照原来的流程换版，不挡', async () => {
    const root = makeRoot();
    const current = program(root, L.programDir, '1.0.0', 'hang');
    const child = spawn(join(current, L.mainExe), [], { detached: true, stdio: 'ignore' });
    if (child.pid !== undefined) running.push(child.pid);
    await waitFor(() => startsOf(current).length === 1);
    const base = await fakeBase(() => ({ status: 401, body: '' }));
    try {
      writeAddress(root, base.port, 'wrong-token', child.pid ?? 0);
      stage(root, '2.0.0', 'ok');
      const logFrom = logSize();
      expect(await runLauncher(root, [L.finishArg], { FENG_LAUNCHER_WAIT_SECONDS: '2' })).toBe(0);
      expect(logSince(logFrom)).toContain('令牌不对');
    } finally {
      await base.close();
    }
    expect(versionIn(join(root, L.programDir))).toBe('2.0.0');
  });

  it('地址里的后台已经退了：不发请求，照原来的流程换版', async () => {
    const root = makeRoot();
    const current = program(root, L.programDir, '1.0.0', 'hang');
    const child = spawn(join(current, L.mainExe), [], { detached: true, stdio: 'ignore' });
    if (child.pid !== undefined) running.push(child.pid);
    await waitFor(() => startsOf(current).length === 1);
    const base = await fakeBase(() => ({
      status: 200,
      body: JSON.stringify({ runningSessions: 0 }),
    }));
    try {
      writeAddress(root, base.port, 'token-B', 999_999);
      stage(root, '2.0.0', 'ok');
      expect(await runLauncher(root, [L.finishArg], { FENG_LAUNCHER_WAIT_SECONDS: '2' })).toBe(0);
    } finally {
      await base.close();
    }
    expect(base.hits).toEqual([]);
    expect(versionIn(join(root, L.programDir))).toBe('2.0.0');
  });

  it('读不到地址文件：不发请求，照原来的流程换版', async () => {
    const root = makeRoot();
    const current = program(root, L.programDir, '1.0.0', 'hang');
    const child = spawn(join(current, L.mainExe), [], { detached: true, stdio: 'ignore' });
    if (child.pid !== undefined) running.push(child.pid);
    await waitFor(() => startsOf(current).length === 1);
    stage(root, '2.0.0', 'ok');
    const logFrom = logSize();
    expect(await runLauncher(root, [L.finishArg], { FENG_LAUNCHER_WAIT_SECONDS: '2' })).toBe(0);
    expect(logSince(logFrom)).toContain('读不到后台地址');
    expect(existsSync(join(root, L.dataDir))).toBe(false);
    expect(versionIn(join(root, L.programDir))).toBe('2.0.0');
  });

  it('上次删旧版时有文件被占着：新版验过了，这次启动接着删掉「程序.旧」', async () => {
    const root = makeRoot();
    const current = program(root, L.programDir, '2.0.0', 'ok');
    writeFileSync(join(current, L.healthyMarker), 'ok');
    program(root, L.previousDir, '1.0.0', 'ok');
    expect(await runLauncher(root, [])).toBe(0);
    expect(existsSync(join(root, L.previousDir))).toBe(false);
    expect(versionIn(current)).toBe('2.0.0');
    await waitFor(() => startsOf(current).length === 1);
  });

  it('换完还没等到新版起来就断了电：没验过的新版换下，换回旧版并写明原因', async () => {
    const root = makeRoot();
    program(root, L.programDir, '2.0.0', 'ok');
    program(root, L.previousDir, '1.0.0', 'ok');
    expect(await runLauncher(root, [])).toBe(0);
    const current = join(root, L.programDir);
    expect(versionIn(current)).toBe('1.0.0');
    expect(existsSync(join(root, L.previousDir))).toBe(false);
    expect(existsSync(join(root, L.brokenDir))).toBe(false);
    expect(resultIn(current)).toMatchObject({
      kind: 'rolledBack',
      from: '1.0.0',
      to: '2.0.0',
      toBuiltAt: BUILT_AT,
    });
    await waitFor(() => startsOf(current).length === 1);
  });

  it('程序文件夹不见了：不弹窗时直接退出码 2', async () => {
    const root = makeRoot();
    expect(await runLauncher(root, [])).toBe(2);
  });

  it('仓库里的启动器源码就是被编进去的那份', () => {
    expect(LAUNCHER_SOURCE.startsWith(SOURCE_ROOT.replace(/[\\/]$/, ''))).toBe(true);
  });
});
