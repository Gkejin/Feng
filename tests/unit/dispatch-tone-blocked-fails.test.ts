/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { removeTempDirSync } from './helpers/remove-temp-dir';
import {
  ACP_COMMAND_EVENT,
  DISPATCH_COMMAND_EVENT,
  DISPATCH_NOTICE_EVENT,
  DISPATCH_STATE_EVENT,
  TASK_BOARD_COMMAND_EVENT,
} from '../../packages/contracts/src/index';

const dispatchPromise = import('../../plugins/dispatch/server/index.mjs');
// @ts-expect-error 模块是 .mjs，没有声明文件
const waitPromise = import('../../plugins/dispatch/mcp/wait.mjs');

const root = fileURLToPath(new URL('../../', import.meta.url));
const temporaryDirs: string[] = [];

function makeHarness(extraCtx: Record<string, unknown> = {}) {
  const events: { event: string; payload: any }[] = [];
  const listeners = new Map<string, ((payload: any) => any)[]>();
  const ctx = {
    emit(event: string, payload: any) {
      events.push({ event, payload });
      for (const handler of [...(listeners.get(event) ?? [])]) {
        handler(payload);
      }
    },
    on(event: string, handler: (payload: any) => any) {
      const current = listeners.get(event) ?? [];
      current.push(handler);
      listeners.set(event, current);
      return () => {
        listeners.set(
          event,
          (listeners.get(event) ?? []).filter((item) => item !== handler),
        );
      };
    },
    effect(fn: () => any) {
      fn();
    },
    'settings:service': { all: () => ({ values: {} }) },
    ...extraCtx,
  };
  return {
    events,
    ctx,
    async command(event: string, payload: Record<string, unknown>) {
      const results = [];
      for (const handler of [...(listeners.get(event) ?? [])]) {
        results.push(await handler(payload));
      }
      return results;
    },
  };
}

async function startPlugin(extraCtx: Record<string, unknown> = {}) {
  const { default: applyDispatch } = await dispatchPromise;
  const harness = makeHarness(extraCtx);
  const scratch = mkdtempSync(
    join(tmpdir(), `pa-${process.env['FENG_TEST_RUN_MARKER'] ?? ''}dispatch-not-sent-`),
  );
  temporaryDirs.push(scratch);
  await applyDispatch(harness.ctx, {
    pluginDir: join(root, 'plugins/dispatch'),
    dataDir: join(scratch, 'data'),
  });
  return harness;
}

afterEach(() => {
  for (const dir of temporaryDirs.splice(0)) {
    removeTempDirSync(dir);
  }
});

function latestDispatchState(events: { event: string; payload: any }[]): any {
  return events.filter((item) => item.event === DISPATCH_STATE_EVENT).at(-1)?.payload.state;
}

function notices(events: { event: string; payload: any }[]): any[] {
  return events.filter((item) => item.event === DISPATCH_NOTICE_EVENT).map((item) => item.payload);
}

function boardQueues(events: { event: string; payload: any }[]): any[] {
  return events
    .filter((item) => item.event === TASK_BOARD_COMMAND_EVENT && item.payload.op === 'queue')
    .map((item) => item.payload);
}

function startedSessions(events: { event: string; payload: any }[]): string[] {
  return events
    .filter((item) => item.event === ACP_COMMAND_EVENT && item.payload.op === 'start')
    .map((item) => item.payload.sessionId);
}

describe('派活没发出去时当场记失败并通知等这件的人', () => {
  it('标题是占位词：不记任务中心，但按任务号记失败、通知带任务号，等这件的人当场拿到原因', async () => {
    const harness = await startPlugin();
    const taskId = 'mcp-title-placeholder';
    await harness.command(DISPATCH_COMMAND_EVENT, {
      op: 'dispatch',
      taskId,
      memberId: 'feng',
      title: 'test',
      text: '做点什么',
    });

    const state = latestDispatchState(harness.events);
    const failure = (state?.dispatchFailures ?? []).find((item: any) => item.taskId === taskId);
    expect(failure?.reasons?.[0]).toContain('占位词');
    const notice = notices(harness.events).find((item) => item.kind === 'tone_blocked');
    expect(notice?.taskId).toBe(taskId);
    // 基座日志里留一行，看得出这件派过、为什么没起。
    const logged = harness.events.find(
      (item) => item.event === 'plugin/log' && String(item.payload.message).includes(taskId),
    );
    expect(String(logged?.payload.message)).toContain('派活没起会话');
    expect(boardQueues(harness.events).find((item) => item.taskId === taskId)).toBeUndefined();
  });

  it('口吻检查挡下：派活记录记成失败、原因就是检查的输出，通知带任务编号', async () => {
    const harness = await startPlugin();
    const taskId = 'mcp-26548-1796839158069';
    await harness.command(DISPATCH_COMMAND_EVENT, {
      op: 'dispatch',
      taskId,
      sessionId: 's-tone',
      memberId: 'feng',
      title: '整理报告',
      text: '任务类型：测试\n跑一遍 npx vitest run 看看',
    });

    const state = latestDispatchState(harness.events);
    const failure = (state?.dispatchFailures ?? []).find((item: any) => item.taskId === taskId);
    expect(failure).toBeTruthy();
    expect(failure.status).toBe('failed');
    expect(failure.reasons[0]).toContain('本机测试更新禁止写全量检查');

    const toneNotice = notices(harness.events).find((item) => item.kind === 'tone_blocked');
    expect(toneNotice?.taskId).toBe(taskId);
    expect(toneNotice?.message).toContain('本机测试更新禁止写全量检查');

    // 任务中心留一件 failed 带原因：query_task 看得到，不再是排队。
    const failedCard = boardQueues(harness.events).find((item) => item.taskId === taskId);
    expect(failedCard?.status).toBe('failed');
    expect(failedCard?.failureReason).toContain('本机测试更新禁止写全量检查');

    expect(startedSessions(harness.events)).not.toContain('s-tone');
  });

  it('工作副本不可用：同样记失败、通知带任务编号，不起会话', async () => {
    const harness = await startPlugin();
    const taskId = 'wt-1';
    await harness.command(DISPATCH_COMMAND_EVENT, {
      op: 'dispatch',
      taskId,
      sessionId: 's-wt',
      memberId: 'feng',
      title: '改一处排版',
      text: '把这段排版改紧凑一点',
      worktree: 'wt-找不到',
    });

    const state = latestDispatchState(harness.events);
    const failure = (state?.dispatchFailures ?? []).find((item: any) => item.taskId === taskId);
    expect(failure).toBeTruthy();
    expect(failure.reasons[0]).toContain('工作副本记录暂时不可用，任务未派发（编号：wt-找不到）');

    const notice = notices(harness.events).find((item) => item.kind === 'worktree_missing');
    expect(notice?.taskId).toBe(taskId);
    expect(notice?.message).toContain('工作副本记录暂时不可用');

    expect(boardQueues(harness.events).find((item) => item.taskId === taskId)?.status).toBe(
      'failed',
    );
    expect(startedSessions(harness.events)).not.toContain('s-wt');
  });

  it('成员不在岗（体检说没装）：活照旧排队，但当场通知带任务编号说清是谁、为什么、怎么办', async () => {
    const harness = await startPlugin();
    const taskId = 't1910';
    await harness.command(DISPATCH_COMMAND_EVENT, {
      op: 'dispatch',
      taskId,
      sessionId: 's-duty',
      memberId: 'antigravity',
      title: '整理旧日志',
      text: '把旧日志归档到一处',
      duty: { antigravity: false },
    });

    const state = latestDispatchState(harness.events);
    expect(state?.deferredTaskIds).toContain(taskId);
    expect((state?.dispatchFailures ?? []).some((item: any) => item.taskId === taskId)).toBe(false);

    const notice = notices(harness.events).find((item) => item.kind === 'duty_blocked');
    expect(notice?.taskId).toBe(taskId);
    expect(notice?.message).toContain('Antigravity 命令行（agy）不在岗（命令行没装或没登录）');
    expect(notice?.message).toContain('装好命令行');
    expect(startedSessions(harness.events)).not.toContain('s-duty');
  });

  it('派活规则判定排队：活照旧排着，但当场通知带任务编号说清为什么', async () => {
    const harness = await startPlugin({
      'dispatch-rules:service': {
        plan: () => ({
          memberId: 'feng',
          model: 'gpt-5',
          effort: 'high',
          allowSameVendorSubSessions: false,
          queued: true,
          ruleId: 'rule-queue',
          reasons: ['并发名额满了'],
        }),
      },
    });
    const taskId = 'rule-queued-1';
    await harness.command(DISPATCH_COMMAND_EVENT, {
      op: 'dispatch',
      taskId,
      sessionId: 's-rule-queued',
      title: '整理旧日志',
      text: '把旧日志归档到一处',
    });

    const state = latestDispatchState(harness.events);
    expect(state?.deferredTaskIds).toContain(taskId);
    expect((state?.dispatchFailures ?? []).some((item: any) => item.taskId === taskId)).toBe(false);

    const notice = notices(harness.events).find((item) => item.kind === 'dispatch_rules_queued');
    expect(notice?.taskId).toBe(taskId);
    expect(notice?.message).toContain('并发名额满了');
    expect(startedSessions(harness.events)).not.toContain('s-rule-queued');
  });

  it('决策卡格式过关但门未决：活留在阻塞，通知带任务编号', async () => {
    const harness = await startPlugin();
    const taskId = 'gate-1';
    await harness.command(DISPATCH_COMMAND_EVENT, {
      op: 'dispatch',
      taskId,
      sessionId: 's-gate',
      memberId: 'feng',
      title: '整理旧日志',
      text: '把旧日志归档到一处',
      decision: {
        decisionId: 'gate-1',
        options: [
          {
            id: 'a',
            label: '先归档',
            files: ['日志/旧'],
            estimateMinutes: 10,
            reversible: true,
            confidence: 'certain',
            recommended: true,
          },
        ],
      },
    });

    const state = latestDispatchState(harness.events);
    expect((state?.dispatchFailures ?? []).some((item: any) => item.taskId === taskId)).toBe(false);

    const notice = notices(harness.events).find((item) => item.kind === 'decision_invalid');
    expect(notice?.taskId).toBe(taskId);
    expect(notice?.message).toContain('决策门未决');
    expect(startedSessions(harness.events)).not.toContain('s-gate');
  });

  it('等交回的人当场拿到失败原因：task_wait / wait.mjs 不再干等', async () => {
    const { pollTask, describeWait } = await waitPromise;
    const reason = '工作副本记录暂时不可用，任务未派发（编号：wt-找不到）';
    const result = await pollTask({
      taskId: 'wt-1',
      timeoutMs: 5_000,
      everyMs: 10,
      sendCommand: () =>
        Promise.resolve({
          states: {
            'dispatch/state': {
              state: {
                dispatchFailures: [
                  {
                    id: 'dispatch-failure-1',
                    taskId: 'wt-1',
                    memberId: 'feng',
                    status: 'failed',
                    queued: false,
                    reasons: [reason],
                    reason,
                    at: Date.now(),
                  },
                ],
              },
            },
          },
        }),
    });

    expect(result.kind).toBe('failed');
    expect(result.status).toBe('failed');
    expect(result.failure?.reason).toBe(reason);
    expect(describeWait(result)).toContain(reason);
  });
});
