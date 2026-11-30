import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  RUNNER,
  createSelfRelease,
  failedStepOf,
  isFengSourceManifest,
  logFileName,
  type SelfReleaseDeps,
} from '../../plugins/dispatch/self-release.mjs';
import { releaseCommand, releaseEnv } from '../../plugins/dispatch/self-release/runner.mjs';

const dirs: string[] = [];
afterEach(() => {
  // 测试自己建的临时目录当场永久删。
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'feng-self-release-'));
  dirs.push(dir);
  return dir;
}

describe('认 Feng 的源码、读出发布的记录', () => {
  it('package.json 叫 feng、有出发布那条命令才算', () => {
    expect(
      isFengSourceManifest(JSON.stringify({ name: 'feng', scripts: { 'pack:发布': 'x' } })),
    ).toBe(true);
    expect(isFengSourceManifest(JSON.stringify({ name: 'feng', scripts: {} }))).toBe(false);
    expect(
      isFengSourceManifest(JSON.stringify({ name: 'other', scripts: { 'pack:发布': 'x' } })),
    ).toBe(false);
    expect(isFengSourceManifest('{')).toBe(false);
  });

  it('卡在哪一步：阶段用日常话说，整轮检查细到哪一项，端到端带上用例名', () => {
    const verify = [
      '$ node scripts/build-release.mjs',
      '== 清掉旧产物，从头编一遍',
      '$ tsc -p packages/contracts/tsconfig.json',
      '== 整轮检查：类型、规范、单测、编译、端到端、视觉',
      '$ pnpm run typecheck && pnpm run lint',
      '$ tsc -p tsconfig.json --noEmit && tsc -p apps/shell/tsconfig.json --noEmit',
    ];
    expect(failedStepOf(verify.join('\n'))).toBe('类型检查没过');
    expect(failedStepOf([...verify, '$ eslint -c config/eslint.config.js .'].join('\r\n'))).toBe(
      '代码规范检查没过',
    );
    expect(
      failedStepOf([...verify, '$ vitest run --config config/vitest.config.ts'].join('\n')),
    ).toBe('单元测试没过');
    const e2e = [
      ...verify,
      '$ playwright test --config config/playwright.config.ts',
      '  1) [端到端] › tests\\e2e\\visual.spec.ts:112:3 › 主链路基线 › 审批卡 浅色 1280 ──────────',
      '  2) [端到端] › tests\\e2e\\notify.spec.ts:25:1 › S13：三段选择 ──',
      '    [端到端] › tests\\e2e\\visual.spec.ts:112:3 › 主链路基线 › 审批卡 浅色 1280 ─────',
    ];
    expect(failedStepOf(e2e.join('\n'))).toBe('端到端测试没过：审批卡 浅色 1280、S13：三段选择');
    expect(failedStepOf('== electron-builder 出程序\n出错了')).toBe('打包程序没过');
    expect(failedStepOf('== 新加的一步\n')).toBe('「新加的一步」这一步没过');
    expect(failedStepOf('npx 不是内部或外部命令')).toBe('没跑起来，看记录');
  });

  it('记录文件名按时间排得开', () => {
    expect(logFileName(new Date(2026, 10, 30, 9, 5, 7).getTime())).toBe(
      '出新版-20261130-090507.txt',
    );
  });
});

/** 假的出发布：run 交回的结果由测试一次次放行。 */
function harness(
  options: {
    feng?: boolean;
    saved?: string;
    staleRelease?: boolean;
    /** 换掉读「发布」里更新清单的那一步：读不出、缺字段。 */
    readRelease?: SelfReleaseDeps['readRelease'];
    /** 读上次状态要等它放行：模拟启动时还没读完就来了新的一轮。 */
    stateGate?: Promise<void>;
  } = {},
) {
  const notices: { kind: string; message: string }[] = [];
  const notes: { taskIds: readonly string[]; text: string }[] = [];
  const runs: {
    repo: string;
    logFile: string;
    finish: (result: { code: number | null; timedOut: boolean }) => void;
  }[] = [];
  const logs = new Map<string, string>();
  let saved = options.saved ?? '';
  let clock = 1_000;
  const deps: SelfReleaseDeps = {
    run: (repo, logFile) =>
      new Promise((resolve) => {
        runs.push({ repo, logFile, finish: resolve });
      }),
    isFengSource: () => Promise.resolve(options.feng ?? true),
    // 「发布」里的更新清单：默认是这次刚打的；staleRelease 时还是上一次的。
    readRelease:
      options.readRelease ??
      (() =>
        Promise.resolve({
          version: '0.1.2',
          builtAt: new Date(options.staleRelease === true ? 0 : clock).toISOString(),
        })),
    readText: (path) => Promise.resolve(logs.get(path) ?? ''),
    readState: () => (options.stateGate ?? Promise.resolve()).then(() => saved),
    writeState: (text) => {
      saved = text;
      return Promise.resolve();
    },
    logFile: (now) => `D:/数据/出新版记录/${now}.txt`,
    emitNotice: (kind, message) => notices.push({ kind, message }),
    note: (taskIds, text) => notes.push({ taskIds, text }),
    changed: () => undefined,
    now: () => (clock += 1_000),
  };
  const release = createSelfRelease(deps);
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  return { release, notices, notes, runs, logs, saved: () => saved, tick };
}

describe('改动并回去以后排队出新版', () => {
  it('不是 Feng 的源码不出；是的话开始出，出好了记版本号、发通知、记到任务上', async () => {
    const other = harness({ feng: false });
    expect(await other.release.request('D:/别的仓库', 'T0')).toBe('skipped');
    expect(other.runs).toHaveLength(0);

    const h = harness();
    expect(await h.release.request('D:/Feng', 'T1')).toBe('started');
    expect(h.release.view()).toMatchObject({ status: 'running', queued: false, taskIds: ['T1'] });
    expect(h.notices.map((notice) => notice.kind)).toEqual(['self_release']);
    expect(h.runs[0]?.repo).toBe('D:/Feng');

    h.runs[0]?.finish({ code: 0, timedOut: false });
    await h.release.settled();
    await h.tick();
    expect(h.release.view()).toMatchObject({ status: 'done', version: '0.1.2', failedStep: '' });
    expect(h.notices.at(-1)).toEqual({
      kind: 'self_release_done',
      message: '新版 0.1.2 出好了，到设置的「关于与更新」点「重启完成更新」换上',
    });
    expect(h.notes.map((note) => note.text)).toEqual([
      '改动并回去了，开始出新版',
      '新版 0.1.2 出好了',
    ]);
    expect(JSON.parse(h.saved())).toMatchObject({ repoPath: 'D:/Feng', view: { status: 'done' } });
  });

  it('出的时候又并进来：标「出完再出一次」，这次出完接着出，带上后来的几件', async () => {
    const h = harness();
    await h.release.request('D:/Feng', 'T1');
    expect(await h.release.request('D:/Feng', 'T2')).toBe('queued');
    expect(await h.release.request('D:/Feng', 'T3')).toBe('queued');
    expect(h.release.view()?.queued).toBe(true);
    expect(h.runs).toHaveLength(1);

    h.runs[0]?.finish({ code: 0, timedOut: false });
    await h.release.settled();
    await h.tick();
    expect(h.runs).toHaveLength(2);
    expect(h.release.view()).toMatchObject({
      status: 'running',
      queued: false,
      taskIds: ['T2', 'T3'],
    });
  });

  it('没出成：从记录里说清卡在哪一步；超时的说停下了；点「再出一次」用同一份源码重出', async () => {
    const h = harness();
    await h.release.request('D:/Feng', 'T1');
    const logFile = h.runs[0]?.logFile ?? '';
    h.logs.set(logFile, '== 整轮检查：类型\n$ vitest run --config config/vitest.config.ts\n');
    h.runs[0]?.finish({ code: 1, timedOut: false });
    await h.release.settled();
    await h.tick();
    expect(h.release.view()).toMatchObject({
      status: 'failed',
      failedStep: '单元测试没过',
      logFile,
    });
    expect(h.notices.at(-1)?.kind).toBe('self_release_failed');

    expect(h.release.retry()).toBe(true);
    expect(h.release.retry()).toBe(false);
    h.runs[1]?.finish({ code: null, timedOut: true });
    await h.release.settled();
    await h.tick();
    expect(h.release.view()?.failedStep).toBe('跑了三个小时还没完，停下了');
  });

  it('退出码是 0、「发布」里却还是上一次的包：算没出成，从记录里说清卡在哪', async () => {
    const h = harness({ staleRelease: true });
    await h.release.request('D:/Feng', 'T1');
    const logFile = h.runs[0]?.logFile ?? '';
    h.logs.set(
      logFile,
      '== 打包验收：没有数据文件夹、没有私人路径、出好的程序能起\n\n没出成：包里带了本机私人路径（4 个文件）\n',
    );
    h.runs[0]?.finish({ code: 0, timedOut: false });
    await h.release.settled();
    await h.tick();
    expect(h.release.view()).toMatchObject({ status: 'failed', failedStep: '打包验收没过' });
    expect(h.notices.at(-1)?.kind).toBe('self_release_failed');
    expect(h.notes.at(-1)?.text).toBe('新版没出成：打包验收没过');
  });

  it('退出码是 0、记录里也没写没出成：清单读不出、缺版本号、不是这次打的，各自说清', async () => {
    const cases: [Parameters<typeof harness>[0], string][] = [
      [
        { readRelease: () => Promise.reject(new Error('没有这份文件')) },
        '跑完了，可读不出「发布」里的更新清单',
      ],
      [
        { readRelease: () => Promise.resolve({ version: '', builtAt: new Date().toISOString() }) },
        '跑完了，可读不出「发布」里的更新清单',
      ],
      [{ staleRelease: true }, '跑完了，可「发布」里的更新清单不是这次打的'],
    ];
    for (const [options, failedStep] of cases) {
      const h = harness(options);
      await h.release.request('D:/Feng', 'T1');
      const logFile = h.runs[0]?.logFile ?? '';
      h.logs.set(logFile, '== 写进「发布」\n\n出好了：风 0.1.2\n');
      h.runs[0]?.finish({ code: 0, timedOut: false });
      await h.release.settled();
      await h.tick();
      expect(h.release.view()).toMatchObject({ status: 'failed', failedStep });
    }
  });

  it('启动时还没读完上次的状态，就来了新的一轮：不拿上次的盖掉它', async () => {
    let open = () => undefined as void;
    const stateGate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const last = {
      status: 'running',
      startedAt: 1,
      finishedAt: null,
      version: '',
      failedStep: '',
      logFile: 'D:/数据/出新版记录/1.txt',
      queued: false,
      taskIds: ['T0'],
    };
    const h = harness({ saved: JSON.stringify({ repoPath: 'D:/Feng', view: last }), stateGate });
    const restoring = h.release.restore();
    expect(await h.release.request('D:/Feng', 'T9')).toBe('started');
    open();
    await restoring;
    expect(h.release.view()).toMatchObject({ status: 'running', taskIds: ['T9'] });
  });

  it('风在出新版时被关掉：下次打开标成没出成，能再出一次', async () => {
    const saved = JSON.stringify({
      repoPath: 'D:/Feng',
      view: {
        status: 'running',
        startedAt: 1,
        finishedAt: null,
        version: '',
        failedStep: '',
        logFile: 'D:/数据/出新版记录/1.txt',
        queued: false,
        taskIds: ['T1'],
      },
    });
    const h = harness({ saved });
    await h.release.restore();
    expect(h.release.view()).toMatchObject({
      status: 'failed',
      failedStep: '出到一半风被关掉了，点「再出一次」重新出',
    });
    expect(h.release.retry()).toBe(true);
    expect(h.runs[0]?.repo).toBe('D:/Feng');

    const fresh = harness({ saved: '{ 坏了' });
    await fresh.release.restore();
    expect(fresh.release.view()).toBeNull();
    expect(fresh.release.retry()).toBe(false);
  });
});

describe('出新版的跑腿程序', () => {
  it('风自己的环境变量不带过去，别的照抄', () => {
    expect(
      releaseEnv({
        PATH: 'C:/node',
        FENG_DATA_DIR: 'D:/数据',
        feng_home: 'D:/家',
        ELECTRON_RUN_AS_NODE: '1',
        ELECTRON_MIRROR: 'https://mirror.example',
        NODE_ENV: 'production',
        EMPTY: undefined,
      }),
    ).toEqual({ PATH: 'C:/node', ELECTRON_MIRROR: 'https://mirror.example' });
    expect(releaseCommand('win32', 'C:/Windows/system32/cmd.exe')).toEqual({
      command: 'C:/Windows/system32/cmd.exe',
      args: ['/d', '/s', '/c', '"npx pnpm pack:发布"'],
      verbatim: true,
    });
    expect(releaseCommand('linux')).toEqual({
      command: 'npx',
      args: ['pnpm', 'pack:发布'],
      verbatim: false,
    });
  });

  it.runIf(process.platform === 'win32')(
    '真起一次：在源码文件夹里经 cmd 跑 npx，输出追加进记录，退出码原样交回，风的变量没带过去',
    () => {
      const repo = tempDir();
      const bin = tempDir();
      const logFile = join(tempDir(), '记录', '出新版.txt');
      // 假的 npx：报出它在哪个文件夹、拿到什么参数、看不看得见风的变量，再用 3 退出。
      writeFileSync(
        join(bin, 'npx.cmd'),
        [
          '@echo off',
          'echo CWD=%CD%',
          'echo ARGS=%1',
          'if defined FENG_DATA_DIR echo LEAK',
          'exit /b 3',
        ].join('\r\n'),
        'utf8',
      );
      const result = spawnSync(process.execPath, [RUNNER, repo, logFile], {
        env: {
          ...process.env,
          PATH: `${bin}${delimiter}${process.env['PATH'] ?? ''}`,
          FENG_DATA_DIR: 'D:/数据',
        },
        encoding: 'utf8',
        timeout: 60_000,
      });
      expect(result.status).toBe(3);
      const log = readFileSync(logFile, 'utf8');
      expect(log).toContain(`CWD=${repo}`);
      expect(log).toContain('ARGS=pnpm');
      expect(log).not.toContain('LEAK');
      expect(log).toContain('出新版退出码 3');
    },
  );
});
