import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ReleaseManifest } from '@feng/contracts';
import { PORTABLE_LAYOUT as L } from '../../apps/shell/src/portable-layout';
import {
  checkWithSettingsGate,
  createPortableUpdateService,
  type PortableUpdateDeps,
} from '../../apps/shell/src/portable-update';
import { writeZip } from '../../scripts/release-zip.mjs';

const roots: string[] = [];
const savedDataDir = process.env['FENG_DATA_DIR'];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  if (savedDataDir === undefined) delete process.env['FENG_DATA_DIR'];
  else process.env['FENG_DATA_DIR'] = savedDataDir;
});

const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
/** 12-10 21:18 装的旧版，12-11 00:59 打了新版：同一版本号，按打包时间判新。 */
const OLD_AT = '2026-12-10T21:18:00.000Z';
const NEW_AT = '2026-12-11T00:59:00.000Z';
const VERSION = '0.1.7';
const OLD_FILES: Record<string, string> = {
  [L.mainExe]: 'old wind',
  'resources/app.asar': 'old code',
  [L.versionFile]: JSON.stringify({
    product: '风',
    version: VERSION,
    builtAt: OLD_AT,
    commit: '',
    dirty: false,
  }),
  [L.bundledLauncher]: 'old launcher',
};
const NEW_FILES: Record<string, string> = {
  ...OLD_FILES,
  'resources/app.asar': 'new code',
  [L.versionFile]: JSON.stringify({
    product: '风',
    version: VERSION,
    builtAt: NEW_AT,
    commit: '',
    dirty: false,
  }),
};

function tree(dir: string, files: Record<string, string>): void {
  for (const [path, data] of Object.entries(files)) {
    const target = join(dir, ...path.split('/'));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, data);
  }
}

/** 本机发布目录：清单和完整包都在里面，报的是 12-11 00:59 那一版。 */
async function publish(dir: string): Promise<void> {
  mkdirSync(dir, { recursive: true });
  const source = mkdtempSync(join(tmpdir(), 'pa-unit-cli-src-'));
  roots.push(source);
  tree(join(source, L.programDir), NEW_FILES);
  writeFileSync(join(source, L.launcher), 'new launcher');
  const fullName = `Feng-${VERSION}-win-x64.zip`;
  await writeZip(join(dir, fullName), [
    { name: `风/${L.launcher}`, path: join(source, L.launcher) },
    ...Object.keys(NEW_FILES).map((path) => ({
      name: `风/${L.programDir}/${path}`,
      path: join(source, L.programDir, ...path.split('/')),
    })),
  ]);
  const info = (name: string) => {
    const data = readFileSync(join(dir, name));
    return { name, size: data.length, sha256: sha(data) };
  };
  const manifest: ReleaseManifest = {
    product: '风',
    version: VERSION,
    builtAt: NEW_AT,
    commit: '',
    executable: L.mainExe,
    files: Object.entries(NEW_FILES).map(([path, data]) => ({
      path,
      sha256: sha(data),
      size: Buffer.byteLength(data),
    })),
    full: info(fullName),
    delta: null,
    notes: '',
  };
  writeFileSync(join(dir, 'feng-update.json'), JSON.stringify(manifest));
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'pa-unit-cli-'));
  roots.push(root);
  process.env['FENG_DATA_DIR'] = join(root, L.dataDir);
  tree(join(root, L.programDir), OLD_FILES);
  writeFileSync(join(root, L.launcher), 'old launcher');
  return { root, publishDir: join(root, '发布') };
}

function service(root: string, extra: Partial<PortableUpdateDeps> = {}) {
  return createPortableUpdateService({
    programRoot: join(root, L.programDir),
    portableRoot: root,
    packaged: true,
    fallbackVersion: VERSION,
    source: () => '',
    mode: () => 'auto',
    tempRoot: join(root, '临时'),
    argv: ['风.exe'],
    log: () => undefined,
    spawnImpl: (() => ({ unref: () => undefined })) as never,
    ...extra,
  });
}

/** 取 start 到 end 之间那一段；任一处找不到给空串，断言当场变红。 */
function between(text: string, start: string, end: string): string {
  const at = text.indexOf(start);
  if (at < 0) return '';
  const stop = text.indexOf(end, at + start.length);
  return stop < 0 ? '' : text.slice(at, stop);
}

/** 只留代码、去掉注释：断言不会被解释文字里的名字骗过去。 */
function codeOnly(text: string): string {
  return text.replace(/\/\/.*$/gmu, '').replace(/\/\*[\s\S]*?\*\//gu, '');
}

const SHELL_MAIN = readFileSync(join(__dirname, '..', '..', 'apps', 'shell', 'main.ts'), 'utf8');

describe('命令行更新等设置里的更新来源', () => {
  it('设置晚到、来源从空变成发布目录时，命令行那次 check(true) 按目录查出新版并备好', async () => {
    const { root, publishDir } = setup();
    await publish(publishDir);
    // 握手刚到、设置没来：来源取到的是空串，先查会按 GitHub 查成「已经是最新版」。
    let source = '';
    let ready = false;
    const update = service(root, { source: () => source, settingsReady: () => ready });
    expect(await update.check(true)).toMatchObject({
      phase: 'idle',
      message: '设置还没到，等设置到了再查新版',
    });
    // 设置到了：source 是本机发布目录，命令行更新重跑同一条 check(true)。
    source = publishDir;
    ready = true;
    const checked = await update.check(true);
    expect(checked).toMatchObject({
      phase: 'staged',
      latestVersion: VERSION,
      latestBuiltAt: NEW_AT,
    });
    // 看得见的结果：新版已备好、就绪标记写着新打包时间，而不是「已经是最新版」。
    const stageRoot = join(root, L.stagedDir);
    expect(readFileSync(join(stageRoot, 'resources', 'app.asar'), 'utf8')).toBe('new code');
    expect(JSON.parse(readFileSync(join(stageRoot, L.readyMarker), 'utf8'))).toMatchObject({
      version: VERSION,
      builtAt: NEW_AT,
    });
  });

  it('--更新 启动后设置一直不到：两分钟兜底记日志并按失败退出，命令行不再永远挂着', () => {
    // 两条通道都得留在源码里：等待中的命令行到了上限要收场，不能等人等到天荒地老。
    const apply = between(SHELL_MAIN, 'function applyShellSettings(', 'app.enableSandbox()');
    expect(apply).toContain('startupUpdatePending');
    const queue = between(
      SHELL_MAIN,
      'function queueStartupUpdate(',
      'function applyShellSettings(',
    );
    // 挂起时真置等待标记，并起超时兜底；两分钟没等到设置就记日志、按失败退出。
    expect(queue).toContain('startupUpdatePending = true');
    expect(queue).toContain('if (!forwarded) startupUpdateOwn = true');
    expect(queue).toContain('setTimeout(');
    const timeoutConst = between(SHELL_MAIN, 'const STARTUP_UPDATE_TIMEOUT_MS =', ';');
    expect(timeoutConst).toBe('const STARTUP_UPDATE_TIMEOUT_MS = 120_000');
    expect(queue).toContain('STARTUP_UPDATE_TIMEOUT_MS');
    expect(queue).toContain('shellLog(');
    expect(queue).toContain('设置一直没到，--更新 没法查新版');
    expect(queue).toContain('按失败退出');
    expect(codeOnly(queue)).toContain('if (own) process.exit(1)');
    // 自己那份失败退不退只看自己的标志：转交来的请求不替它做决定。
    const timeoutBody = between(
      queue,
      'startupUpdateTimer = setTimeout(',
      'STARTUP_UPDATE_TIMEOUT_MS);',
    );
    expect(codeOnly(timeoutBody)).toContain('const own = startupUpdateOwn');
    expect(codeOnly(timeoutBody)).toContain('if (own) process.exit(1)');
    // 设置真到了就取消兜底：applyShellSettings 调的时候还没取消会白记一条超时。
    expect(apply.indexOf('clearStartupUpdateTimeout()')).toBeLessThan(
      apply.indexOf('void updateFromCommandLine({ forwarded: !own })'),
    );
    // 转交来的等超时只记日志，绝不把主实例退出。
  });

  it('自己那份和转交的分开记：设置到了优先跑自己那份，失败按自己的份退出', () => {
    const queue = between(
      SHELL_MAIN,
      'function queueStartupUpdate(',
      'function applyShellSettings(',
    );
    expect(queue).toContain('if (!forwarded) startupUpdateOwn = true');
    const apply = between(SHELL_MAIN, 'function applyShellSettings(', 'app.enableSandbox()');
    // 设置到了只跑一趟：有自己那份就按自己的（失败退），只有转交才按转交（失败不退）。
    expect(apply).toContain('const own = startupUpdateOwn');
    expect(apply).toContain('void updateFromCommandLine({ forwarded: !own })');
    expect(apply).toContain('startupUpdateOwn = false');
  });

  it('更新中和正在退出时再来的转交只记日志，不叠第二个启动器', () => {
    const command = between(
      SHELL_MAIN,
      'async function updateFromCommandLine(',
      'function restoreExistingWindow()',
    );
    expect(command).toContain('if (updateRunning || quitting)');
    expect(command).toContain('已经在更新或正在退出，这次 --更新 请求忽略');
    expect(command).toContain('updateRunning = true');
    expect(command).toContain('finally');
    expect(command).toContain('updateRunning = false');
    const quit = between(SHELL_MAIN, 'function quitApp(', 'ipcMain.on(TITLE_BAR_COLORS_CHANNEL');
    // 退出流程一开始就立标记，apply 起了启动器、quitApp 还没走完时再来的转交也会被挡。
    expect(quit).toContain('quitting = true');
  });

  it('没等到设置时转交门不查新版、不交失败状态，等设置到了才把 staged 结果交回', async () => {
    const { root, publishDir } = setup();
    await publish(publishDir);
    let source = '';
    let ready = false;
    const update = service(root, { source: () => source, settingsReady: () => ready });
    let checked = 0;
    const countingCheck = (manual: boolean) => {
      checked += 1;
      return update.check(manual);
    };
    const gate = checkWithSettingsGate({ ready: () => ready, check: countingCheck }, true);
    // 设置没到：门把请求挡住，既没查新版，也没交回会让主实例退出的失败结果。
    expect(checked).toBe(0);
    expect(await gate).toMatchObject({ phase: 'idle', message: '' });
    // 设置到了：同一扇门把真正查到的 staged 结果交回。
    source = publishDir;
    ready = true;
    const staged = await checkWithSettingsGate({ ready: () => ready, check: countingCheck }, true);
    // 两次请求里只有第二次（设置到了）真进了 check；第一次在门口就被挡住。
    expect(checked).toBe(1);
    expect(staged.phase).toBe('staged');
    expect(readFileSync(join(root, L.stagedDir, L.readyMarker), 'utf8')).toContain(NEW_AT);
  });

  it('第二实例转交 --更新 时设置没到：先挂起等设置，绝不调用 process.exit(1)', () => {
    const handler = between(SHELL_MAIN, "app.on('second-instance'", "app.setPath('sessionData'");
    const branch = between(handler, 'if (argv.includes(UPDATE_ARG))', 'restoreExistingWindow()');
    // 设置没到时只置等待标记，设置到了再查再换；主实例不能被第二实例的失败结果退出。
    expect(branch).toContain('settingsSourceReady');
    expect(branch).toContain('queueStartupUpdate(true)');
    // 设置已到才查；设置没到这一支既不起会退出主实例的更新流程，也不直接 exit。
    expect(branch).toContain('void updateFromCommandLine({ forwarded: true })');
    expect(codeOnly(branch)).not.toContain('process.exit(1)');
    // 主实例自己的那次命令行更新：结果不是 staged 才退出（正常地在自己进程里查、自己收场）。
    const command = between(
      SHELL_MAIN,
      'async function updateFromCommandLine(',
      'function restoreExistingWindow()',
    );
    expect(command).toContain('checkWithSettingsGate(');
    const fail = between(command, 'const fail = (message: string', 'try {');
    expect(fail).toContain('if (!options.forwarded) quitApp()');
    expect(codeOnly(fail)).not.toContain('process.exit(1)');
  });

  it('查不到新版或没换成：第一实例连后台一起退，转交来的请求只记日志不退出主实例', () => {
    const command = between(
      SHELL_MAIN,
      'async function updateFromCommandLine(',
      'function restoreExistingWindow()',
    );
    const fail = between(command, 'const fail = (message: string', 'try {');
    // 写进日志的结果看得见，退出走「连后台一起退」那条路而不是裸退留下孤儿后台。
    expect(fail).toContain('shellLog(message, error)');
    expect(fail).toContain('if (!options.forwarded) quitApp()');
    expect(codeOnly(fail)).not.toContain('process.exit(1)');
    // 查不到、没换成、出错三处都汇到同一个收场，不是某一支漏掉。
    expect(codeOnly(command)).toContain('fail(`[命令行更新] 没换版：${checked.message}`)');
    expect(codeOnly(command)).toContain('fail(`[命令行更新] 没换成：${state.message}`)');
    expect(codeOnly(command)).toContain("fail('[命令行更新] 出错', error)");
  });
});
