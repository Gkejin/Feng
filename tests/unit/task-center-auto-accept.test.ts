import { execFileSync, spawn as nodeSpawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { createTaskCenterStore, openStore } from '../../packages/store/src/index';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

// 覆盖：plugins/task-board/center.mjs、plugins/task-board/center-service.mjs

const scheduler = { role: 'scheduler', memberId: 'main-brain' } as const;
const dispatcher = { role: 'dispatcher' } as const;
const NOW = 1_000_000;
const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));

interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}
interface ExecCapability {
  run: (
    command: string,
    args: readonly string[],
    options?: { readonly cwd?: string; readonly timeoutMs?: number },
  ) => Promise<ExecResult>;
}

// 起进程由基座执行器注入（server/auto-verify.mjs）：单测照同一条路绑一个真起子进程的执行器，
// 不绑的话自动验收永远按「没有受控命令执行能力」算，走不到通过那一步。
const { bindVerifyExec } = (await import(
  new URL('../../plugins/task-board/server/auto-verify.mjs', import.meta.url).href
)) as unknown as { bindVerifyExec: (exec: ExecCapability | null) => void };
bindVerifyExec({
  run(command, args, options = {}) {
    return new Promise<ExecResult>((resolve) => {
      let child;
      try {
        child = nodeSpawn(command, [...args], {
          cwd: options.cwd,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (error) {
        resolve({ code: -1, stdout: '', stderr: String(error), timedOut: false });
        return;
      }
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      let settled = false;
      const timer = setTimeout(
        () => {
          timedOut = true;
          child.kill();
        },
        typeof options.timeoutMs === 'number' ? options.timeoutMs : 10 * 60 * 1000,
      );
      const finish = (code: number | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ code, stdout, stderr, timedOut });
      };
      child.stdout?.on('data', (chunk) => {
        stdout += String(chunk);
      });
      child.stderr?.on('data', (chunk) => {
        stderr += String(chunk);
      });
      child.on('error', (error) => {
        stderr += String(error);
        finish(-1);
      });
      child.on('close', (code) => {
        finish(typeof code === 'number' ? code : -1);
      });
    });
  },
});

interface TaskLike {
  id: string;
  status: string;
  review?: { verdict: string; note: string; output: string } | null;
  autoAcceptTriedAt?: number | null;
  submission?: { check?: unknown } | null;
}
interface EventLike {
  taskId: string;
  kind: string;
  text: string;
}
interface ResultLike {
  ok: boolean;
  error: string;
  task?: { id: string };
  events: EventLike[];
  changed: string[];
  autoAccept: Promise<void> | null;
}
interface ServiceLike {
  publish(actor: unknown, input: unknown, requestId?: string): ResultLike;
  claim(actor: unknown, input: unknown, requestId?: string): ResultLike;
  attachWorktree(actor: unknown, input: unknown, requestId?: string): ResultLike;
  submit(actor: unknown, input: unknown, requestId?: string): ResultLike;
  sweep(requestId?: string): ResultLike;
  view(): { tasks: TaskLike[]; events: EventLike[] };
}

// 测试自己建的临时目录：主仓、每件活一个工作副本，跑完自己删。
const root = mkdtempSync(join(tmpdir(), 'feng-auto-accept-'));
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

/** 提交钩子里跑这份测试时父进程带着 GIT_* 变量，不摘掉会写进钩子的临时索引。 */
function git(cwd: string, ...args: string[]): string {
  const env = { ...process.env };
  delete env['GIT_INDEX_FILE'];
  delete env['GIT_DIR'];
  delete env['GIT_WORK_TREE'];
  return execFileSync('git', args, {
    cwd,
    env,
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

// 主仓：一件活一个提交，交回时贴的提交号得真在里面。
const main = join(root, 'main');
mkdirSync(join(main, 'src'), { recursive: true });
git(main, 'init', '-q');
git(main, 'config', 'user.email', 'test@feng.local');
git(main, 'config', 'user.name', '测试');
let committed = 0;

/** 在主仓里提交一个新文件，返回提交号；写范围就是那个文件。 */
function commitOne(): { hash: string; scope: string } {
  committed += 1;
  const scope = `src/a${committed}.js`;
  writeFileSync(join(main, scope), `export const a = ${committed};\n`);
  git(main, 'add', '.');
  git(main, 'commit', '-q', '-m', `第 ${committed} 件`);
  return { hash: git(main, 'rev-parse', 'HEAD'), scope };
}

let made = 0;
/** 工作副本：从主仓克隆一份，验收命令在这里跑，提交号在这里也查得到。 */
function worktree(files: Record<string, string>): string {
  made += 1;
  const dir = join(root, `wt${made}`);
  git(main, 'clone', '-q', '.', dir);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

/** 发一件、领走、挂工作副本、交回，返回任务号；工作副本在提交之后克隆，提交号在里面查得到。 */
function submitOne(
  service: ServiceLike,
  options: { verify: string; files: Record<string, string> },
): string {
  const { hash, scope } = commitOne();
  const worktreeDir = worktree(options.files);
  const published = service.publish(scheduler, {
    title: '改登录页',
    goal: '登录按钮点了有反应',
    repoPath: main,
    writeScope: [scope],
    readOnly: false,
    steps: ['改代码'],
    verify: options.verify,
  });
  expect(published.error).toBe('');
  const id = published.task!.id;
  expect(
    service.claim(dispatcher, { taskId: id, memberId: 'feng', sessionId: 'feng-s1' }).error,
  ).toBe('');
  expect(service.attachWorktree(dispatcher, { taskId: id, worktreePath: worktreeDir }).error).toBe(
    '',
  );
  const submitted = service.submit(dispatcher, {
    taskId: id,
    commit: hash,
    changedFiles: [scope],
    summary: '改好了',
  });
  expect(submitted.error).toBe('');
  expect(submitted.ok).toBe(true);
  return id;
}

function statusOf(service: ServiceLike, id: string): string {
  return service.view().tasks.find((task) => task.id === id)?.status ?? '';
}

/** 一次 sweep 加它的自动验收：跑验收命令，跑完再断言。 */
async function sweepAndWait(service: ServiceLike): Promise<void> {
  const result = service.sweep();
  await result.autoAccept;
}

describe('任务中心：机器核过的交回自动通过', () => {
  it('合格的一件：重跑验收命令过了，以调度身份通过，备注写机器核过、带验收输出', async () => {
    const service = createCenterService({ now: () => NOW }) as unknown as ServiceLike;
    const id = submitOne(service, {
      verify: '`node --check ok.js`',
      files: { 'ok.js': 'const ok = 1;\n' },
    });
    await sweepAndWait(service);

    const task = service.view().tasks.find((item) => item.id === id);
    expect(task?.status).toBe('accepted');
    expect(task?.review).toMatchObject({ verdict: 'accepted', note: '机器核过自动通过' });
    expect(task?.review?.output).toContain('通过：node --check ok.js');

    // 自动通过发一条推送事件：派活方经事件表收得到，带备注和机器核过的说法。
    const accepted = service
      .view()
      .events.find((item) => item.kind === 'accepted' && item.taskId === id);
    expect(accepted?.text).toContain('机器核过自动通过');
  });

  it('第五件留给主助手：前四件自动过，第五件不动，记一条抽样事件', async () => {
    const service = createCenterService({ now: () => NOW }) as unknown as ServiceLike;
    const ids: string[] = [];
    for (let index = 0; index < 5; index += 1) {
      ids.push(
        submitOne(service, {
          verify: '`node --check ok.js`',
          files: { 'ok.js': 'const ok = 1;\n' },
        }),
      );
      await sweepAndWait(service);
    }

    expect(ids.slice(0, 4).map((id) => statusOf(service, id))).toEqual([
      'accepted',
      'accepted',
      'accepted',
      'accepted',
    ]);
    expect(statusOf(service, ids[4]!)).toBe('submitted');
    const sampled = service
      .view()
      .events.find((item) => item.kind === 'auto_accept_sampled' && item.taskId === ids[4]);
    expect(sampled).toBeDefined();
    expect(sampled?.text).toContain('留给主助手验收');
  });

  it('验收命令没过：不自动通过，留给主助手，再扫也不重跑', async () => {
    const service = createCenterService({ now: () => NOW }) as unknown as ServiceLike;
    const id = submitOne(service, {
      verify: '`node --check bad.js`',
      files: { 'bad.js': 'const = ;\n' },
    });
    await sweepAndWait(service);

    const task = service.view().tasks.find((item) => item.id === id);
    expect(task?.status).toBe('submitted');
    expect(task?.review).toBe(null);
    expect(Number.isFinite(task?.autoAcceptTriedAt)).toBe(true);
    const failures = () =>
      service
        .view()
        .events.filter((item) => item.kind === 'auto_accept_failed' && item.taskId === id);
    expect(failures()).toHaveLength(1);
    expect(failures()[0]?.text).toContain('留给主助手');

    // 试过一次就留给主助手：再扫不会把同一件反复重跑。
    await sweepAndWait(service);
    expect(statusOf(service, id)).toBe('submitted');
    expect(failures()).toHaveLength(1);
  });

  it('重启后计数接着算：先自动过四件，换一个服务实例接着扫，第五件仍留给主助手', async () => {
    const dir = mkdtempSync(join(root, 'db-'));
    const opened = openStore(join(dir, 'center.db'), migrationsDir);
    try {
      const store = createTaskCenterStore(opened);
      const first = createCenterService({ store, now: () => NOW }) as unknown as ServiceLike;
      const firstIds: string[] = [];
      for (let index = 0; index < 4; index += 1) {
        firstIds.push(
          submitOne(first, {
            verify: '`node --check ok.js`',
            files: { 'ok.js': 'const ok = 1;\n' },
          }),
        );
        await sweepAndWait(first);
      }
      expect(firstIds.map((id) => statusOf(first, id))).toEqual([
        'accepted',
        'accepted',
        'accepted',
        'accepted',
      ]);

      // 重启：同一份存档，换一个服务实例，计数从存档里的 meta 接着算。
      const second = createCenterService({ store, now: () => NOW }) as unknown as ServiceLike;
      const fifth = submitOne(second, {
        verify: '`node --check ok.js`',
        files: { 'ok.js': 'const ok = 1;\n' },
      });
      await sweepAndWait(second);
      expect(statusOf(second, fifth)).toBe('submitted');
      expect(
        second
          .view()
          .events.some((item) => item.kind === 'auto_accept_sampled' && item.taskId === fifth),
      ).toBe(true);
    } finally {
      opened.close();
    }
  });

  it('核不了的件不动它：没有工作副本、验收里抽不到命令，留给主助手', async () => {
    const service = createCenterService({ now: () => NOW }) as unknown as ServiceLike;
    const id = submitOne(service, { verify: '看任务状态', files: {} });
    await sweepAndWait(service);
    expect(statusOf(service, id)).toBe('submitted');
    const left = service
      .view()
      .events.find((item) => item.kind === 'auto_accept_failed' && item.taskId === id);
    expect(left?.text).toContain('留给主助手');
  });
});
