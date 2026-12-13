import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';
import {
  accept,
  claim,
  createCenter,
  LEASE_MS,
  processExited,
  publish,
  renew,
  SELF_LEASE_MS,
  snapshotOf,
  startBySelf,
  sweep,
  type Center,
} from '../../plugins/task-board/center.mjs';

const scheduler = { role: 'scheduler', memberId: 'main-brain' } as const;
const dispatcher = { role: 'dispatcher' } as const;
const NOW = 1_000_000;

function leaf(extra: Record<string, unknown> = {}) {
  return {
    title: '改登录页',
    goal: '登录按钮点了有反应',
    repoPath: 'D:/仓库',
    writeScope: ['src/login'],
    steps: ['改 src/login/Button.tsx 的点击处理', '跑单测'],
    verify: 'npx vitest run src/login',
    ...extra,
  };
}

function published(center: Center, extra: Record<string, unknown> = {}) {
  const result = publish(center, scheduler, leaf(extra), NOW);
  expect(result.error).toBe('');
  return result.task!.id;
}

describe('任务中心：自做件续租和失联件验收', () => {
  it('自做件被派活续租后租期仍是 4 小时', () => {
    const center = createCenter();
    const id = published(center);
    expect(startBySelf(center, scheduler, { taskId: id, who: '主助手' }, NOW).error).toBe('');
    expect(center.tasks.get(id)?.claim?.leaseUntil).toBe(NOW + SELF_LEASE_MS);

    const renewedAt = NOW + 60_000;
    expect(renew(center, dispatcher, { taskId: id }, renewedAt).ok).toBe(true);
    expect(center.tasks.get(id)?.claim?.leaseUntil).toBe(renewedAt + SELF_LEASE_MS);
    // 再过半小时也没到自做件的租期，别被看门狗缩成失联、放开文件。
    expect(sweep(center, renewedAt + LEASE_MS + 1).changed).toEqual([]);
    expect(center.tasks.get(id)?.status).toBe('claimed');
  });

  it('自做件租期到点后 sweep 只写 watchAlert 预警，不擅自标失联', () => {
    const center = createCenter();
    const id = published(center);
    startBySelf(center, scheduler, { taskId: id, who: '主助手' }, NOW);
    const expiredAt = NOW + SELF_LEASE_MS + 1;
    const swept = sweep(center, expiredAt);
    expect(swept.changed).toEqual([id]);
    expect(swept.events.some((ev) => ev.kind === 'watch_alert')).toBe(true);
    expect(center.tasks.get(id)?.status).toBe('claimed');
    expect(center.tasks.get(id)?.claim?.watchAlert).toMatchObject({
      kind: 'lease_expired',
      reason: 'lease_expired',
      repeatCount: 1,
    });
    expect(center.tasks.get(id)?.lastClaim).toBeNull();
  });

  it('自做件失联后 note 带提交号直接验收，不用先 task_start', () => {
    const center = createCenter();
    const id = published(center);
    startBySelf(center, scheduler, { taskId: id, who: '主助手' }, NOW);
    const lostAt = NOW + 1;
    expect(
      processExited(center, scheduler, { taskId: id, reason: '主会话退出' }, lostAt).changed,
    ).toEqual([id]);
    expect(center.tasks.get(id)?.status).toBe('lost');
    expect(center.tasks.get(id)?.lastClaim).toMatchObject({ bySelf: true, memberId: '主助手' });

    // 存档读回来仍认得出是自做件。
    const reloaded = createCenter(snapshotOf(center));
    const result = accept(reloaded, scheduler, { taskId: id, note: '提交 abc1234' }, lostAt + 1);
    expect(result.error).toBe('');
    expect(result.events[0]?.text).toContain('失联后按提交号验收');
    expect(reloaded.tasks.get(id)?.status).toBe('accepted');
    expect(reloaded.tasks.get(id)?.doneBySelf).toBe(true);
  });

  it('成员件失联后 note 带提交号直接验收', () => {
    const center = createCenter();
    const id = published(center);
    expect(claim(center, dispatcher, { memberId: 'feng', sessionId: 'feng-s1' }, NOW).ok).toBe(
      true,
    );
    expect(processExited(center, dispatcher, { taskId: id, reason: '窗口被关' }, NOW + 1).ok).toBe(
      true,
    );
    expect(center.tasks.get(id)?.status).toBe('lost');
    expect(center.tasks.get(id)?.lastClaim).toMatchObject({ bySelf: false, memberId: 'feng' });

    const result = accept(
      center,
      scheduler,
      { taskId: id, note: '成员已提交，提交 def5678' },
      NOW + 2,
    );
    expect(result.error).toBe('');
    expect(result.events[0]?.text).toContain('失联后按提交号验收');
    expect(center.tasks.get(id)?.status).toBe('accepted');
    expect(center.tasks.get(id)?.doneBySelf).toBe(false);
  });

  it('失联件 note 没提交号仍不能验收：文件路径不算提交号', () => {
    const center = createCenter();
    const selfId = published(center);
    startBySelf(center, scheduler, { taskId: selfId, who: '主助手' }, NOW);
    expect(
      processExited(center, scheduler, { taskId: selfId, reason: '主会话退出' }, NOW + 1).ok,
    ).toBe(true);
    const selfBad = accept(
      center,
      scheduler,
      { taskId: selfId, note: '做完了，改了 src/login/a.ts' },
      NOW + 2,
    );
    expect(selfBad.ok).toBe(false);
    expect(selfBad.error).toContain('失联');
    expect(center.tasks.get(selfId)?.status).toBe('lost');

    const memberTask = published(center, { writeScope: ['docs/说明.md'] });
    claim(center, dispatcher, { memberId: 'feng', sessionId: 'feng-s2' }, NOW);
    processExited(center, dispatcher, { taskId: memberTask, reason: '会话关了' }, NOW + 1);
    const memberBad = accept(
      center,
      scheduler,
      { taskId: memberTask, note: '做完了，没写提交号' },
      NOW + 2,
    );
    expect(memberBad.ok).toBe(false);
    expect(memberBad.error).toContain('提交号');
    expect(center.tasks.get(memberTask)?.status).toBe('lost');
  });
});

interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/** 服务层验失联件时经基座执行器真起 git，照 task-center-commit-verify.test.ts 的写法绑一个执行器。 */
const exec: {
  run(
    command: string,
    args: readonly string[],
    options?: { readonly timeoutMs?: number },
  ): Promise<ExecResult>;
} = {
  run(command, args, options = {}) {
    return new Promise<ExecResult>((resolve) => {
      const child = spawn(command, [...args], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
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
};

function git(cwd: string, ...args: string[]): string {
  // 提交钩子里跑这份测试时别让父进程的 GIT_INDEX_FILE 指到钩子的临时索引。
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

const tempRepo = mkdtempSync(join(tmpdir(), 'feng-lost-accept-'));
afterAll(() => {
  rmSync(tempRepo, { recursive: true, force: true });
});
git(tempRepo, 'init', '-q');
git(tempRepo, 'config', 'user.email', 'test@feng.local');
git(tempRepo, 'config', 'user.name', '测试');
mkdirSync(join(tempRepo, 'src', 'login'), { recursive: true });
writeFileSync(join(tempRepo, 'src', 'login', 'a.ts'), 'export const a = 1;\n');
git(tempRepo, 'add', 'src/login/a.ts');
git(tempRepo, 'commit', '-q', '-m', '真实提交');
const realHash = git(tempRepo, 'rev-parse', '--short=7', 'HEAD');

interface AcceptResult {
  ok: boolean;
  error: string;
  task?: { id: string };
  events?: { kind: string }[];
}
interface TaskView {
  id: string;
  status: string;
  claim?: {
    watchAlert?: {
      kind?: string;
      reason?: string;
      repeatCount?: number;
    } | null;
  } | null;
}
interface ServiceLike {
  publish(actor: unknown, input: unknown): AcceptResult;
  startBySelf(actor: unknown, input: unknown): AcceptResult;
  processExited(actor: unknown, input: unknown): AcceptResult;
  sweep(): AcceptResult;
  accept(actor: unknown, input: unknown): AcceptResult | Promise<AcceptResult>;
  view(): { tasks: TaskView[] };
}

/** 建一件自做后因会话退出进入失联的件，note 里的提交号要经服务层核过才准验收。 */
function lostService() {
  let now = NOW;
  const service = createCenterService({ exec, now: () => now }) as unknown as ServiceLike;
  const id = service.publish(scheduler, leaf({ repoPath: tempRepo })).task!.id;
  expect(service.startBySelf(scheduler, { taskId: id, who: '主助手' }).ok).toBe(true);
  now += 1;
  expect(service.processExited(scheduler, { taskId: id, reason: '主会话退出' }).ok).toBe(true);
  expect(service.view().tasks.find((task) => task.id === id)?.status).toBe('lost');
  return { service, id };
}

describe('任务中心服务：失联件验收前核 note 里的提交号', () => {
  it('自做件租期到点后服务层 sweep 只写 watchAlert 预警，保持进行中不擅自标失联', () => {
    let now = NOW;
    const service = createCenterService({ exec, now: () => now }) as unknown as ServiceLike;
    const id = service.publish(scheduler, leaf({ repoPath: tempRepo })).task!.id;
    expect(service.startBySelf(scheduler, { taskId: id, who: '主助手' }).ok).toBe(true);
    now += SELF_LEASE_MS + 1;
    const swept = service.sweep();
    expect(swept.ok).toBe(true);
    expect(swept.events?.some((ev) => ev.kind === 'watch_alert')).toBe(true);
    const task = service.view().tasks.find((item) => item.id === id);
    expect(task?.status).toBe('claimed');
    expect(task?.claim?.watchAlert).toMatchObject({
      kind: 'lease_expired',
      reason: 'lease_expired',
      repeatCount: 1,
    });
  });

  it('提交号在临时仓库里不存在：回失败带原因，状态仍是失联', async () => {
    const { service, id } = lostService();
    const result = await service.accept(scheduler, { taskId: id, note: '提交 a3f9c21' });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('a3f9c21');
    expect(result.error).toContain('不存在');
    expect(service.view().tasks.find((task) => task.id === id)?.status).toBe('lost');
  });

  it('真提交号照常验收通过', async () => {
    const { service, id } = lostService();
    const result = await service.accept(scheduler, { taskId: id, note: `提交 ${realHash}` });
    expect(result.ok).toBe(true);
    expect(service.view().tasks.find((task) => task.id === id)?.status).toBe('accepted');
  });
});
