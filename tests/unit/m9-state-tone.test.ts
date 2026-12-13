/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const boardPromise = import('../../plugins/task-board/state.mjs');
const boardServerPromise = import('../../plugins/task-board/server/index.mjs');
const { localDayKey } = await import('../../packages/usage/src/index.mjs');
const dispatchPromise = import('../../plugins/dispatch/state.mjs');
const groupsPromise = import('../../plugins/groups/state.mjs');
const tonePromise = import('../../plugins/dispatch/tone-check.mjs');

async function loadModules() {
  const [board, dispatchState, groupsState, tone] = await Promise.all([
    boardPromise,
    dispatchPromise,
    groupsPromise,
    tonePromise,
  ]);
  return { board, boardServer: await boardServerPromise, dispatchState, groupsState, tone };
}

const fullOption = {
  id: 'a',
  label: '短版',
  files: ['甲文件'],
  estimateMinutes: 3,
  reversible: true,
  confidence: 'certain',
  recommended: true,
};

describe('M9 任务清单与口吻检查纯逻辑', () => {
  it('决策门选项缺任一代价都不可提交', async () => {
    const { board } = await loadModules();
    for (const field of ['files', 'estimateMinutes', 'reversible'] as const) {
      const option = { ...fullOption };
      delete option[field];
      const checked = board.validateDecision({
        question: '怎么改？',
        options: [option],
      });
      expect(checked.ok).toBe(false);
      expect(checked.error).toContain(
        field === 'files' ? '改哪些文件' : field === 'estimateMinutes' ? '大概多久' : '能不能撤',
      );
    }
    expect(board.validateDecision({ question: '怎么改？', options: [fullOption] }).ok).toBe(true);
  });

  it('门未决时任务 blocked，解决后回到 queued，静态层只装载一次并生成 recap', async () => {
    const { board } = await loadModules();
    const state = board.createTaskBoardState();
    const task = board.queueTask(state, {
      taskId: 't-1',
      title: '整理报告',
      groupId: 'g-9',
      groupName: '交接群',
      memberIds: ['fake-a', 'fake-b'],
      sessionIds: ['s-a'],
      text: '中文说明',
    });
    const gate = board.createDecision(state, {
      taskId: task.id,
      question: '怎么改？',
      options: [fullOption],
    });
    expect(gate.ok).toBe(true);
    expect(task.status).toBe('blocked');
    expect(gate.decision.submittable).toBe(true);

    expect(board.loadStaticContext(state, { sessionId: 's-a', taskId: task.id }).loaded).toBe(true);
    expect(board.loadStaticContext(state, { sessionId: 's-a', taskId: task.id }).loaded).toBe(
      false,
    );
    expect(board.viewState(state).contextLoads).toHaveLength(1);

    board.resolveDecision(state, { decisionId: gate.decision.id, optionId: fullOption.id });
    expect(task.status).toBe('queued');

    const handoff = board.buildRecap(state, {
      taskId: task.id,
      memberId: 'fake-b',
      groupName: '交接群',
    });
    expect(handoff?.recap).toContain('前情提要：');
    expect(handoff?.recap).toContain('任务「整理报告」在群 交接群里。');
    expect(handoff?.recap).not.toContain(task.id);
    expect(handoff?.recap).not.toContain('g-9');

    const missing = board.createTaskBoardState();
    const unnamed = board.queueTask(missing, {
      taskId: 't-unnamed',
      title: '',
      groupId: 'g-missing',
      memberIds: ['fake-a'],
      sessionIds: [],
      text: '',
    });
    unnamed.title = '';
    const unnamedRecap = board.buildRecap(missing, { taskId: unnamed.id });
    expect(unnamedRecap?.recap).toContain('任务「这件活」在群 这个群里。');

    board.recordUsageForGroup(state, {
      sessionId: 's-a',
      memberId: 'fake-a',
      used: 10,
      size: 8192,
      cost: 0.01,
      day: '2026-11-19',
    });
    board.recordUsageForGroup(state, {
      sessionId: 's-a',
      memberId: 'fake-a',
      used: 20,
      size: 4096,
      cost: 0.02,
      day: '2026-11-19',
    });
    expect(board.viewState(state).usageByGroup[0]).toMatchObject({
      groupId: 'g-9',
      used: 30,
      size: 8192,
      cost: 0.03,
    });
  });

  it('用量日键用本地日；只报花费的日志不写用量 +0', async () => {
    const { board } = await loadModules();
    const state = board.createTaskBoardState();
    board.queueTask(state, {
      taskId: 't-usage',
      title: '用量任务',
      groupId: 'g-usage',
      memberIds: ['fake-a'],
      sessionIds: ['s-usage'],
      text: '中文说明',
    });
    const at = new Date(2026, 0, 2, 0, 30).getTime();
    board.recordUsageForGroup(state, {
      sessionId: 's-usage',
      memberId: 'fake-a',
      cost: 1.23,
      currency: '',
      at,
    });
    const row = board.viewState(state).usageByGroup[0];
    expect(row?.day).toBe(localDayKey(at));
    const log = board.viewState(state).logs.find((item) => item.kind === 'usage')?.text ?? '';
    expect(log).toContain('花费 1.23（没报币种）');
    expect(log).not.toContain('用量 +0');
  });

  it('群归属优先认 sessionId，conversationId 不同也归原群', async () => {
    const { board, boardServer } = await loadModules();
    const state = board.createTaskBoardState();
    board.queueTask(state, {
      taskId: 't-mapping',
      title: '映射任务',
      groupId: 'g-original',
      memberIds: ['fake-a'],
      sessionIds: ['s-called'],
      text: '中文说明',
    });
    expect(boardServer.usageSessionId({ sessionId: 's-called', conversationId: 's-other' })).toBe(
      's-called',
    );
    board.recordUsageForGroup(state, {
      sessionId: boardServer.usageSessionId({
        sessionId: 's-called',
        conversationId: 's-other',
      }),
      memberId: 'fake-a',
      used: 10,
      size: 8192,
      day: '2026-01-02',
    });
    expect(board.viewState(state).usageByGroup[0]?.groupId).toBe('g-original');
  });

  it('假检查器可以直接注入，脚本路径不写死在仓库里', async () => {
    const { tone } = await loadModules();
    const rejected = await tone.checkToneCard('随便写点什么', {
      checker: (text: string) => ({ ok: false, problems: [`口吻不对：${text}`] }),
    });
    expect(rejected).toMatchObject({ ok: false, problems: ['口吻不对：随便写点什么'] });
    const skipped = await tone.checkToneCard('随便写点什么', { scriptPath: '' });
    expect(skipped).toMatchObject({ ok: true, skipped: true });
  });

  it('暂停恢复消息同时说清时长与期间事件', async () => {
    const { dispatchState } = await loadModules();
    const state = dispatchState.createDispatchState();
    dispatchState.beginPause(state, 1000);
    state.pauseStoppedRounds = 1;
    state.pauseBlockedPrompts = 2;
    dispatchState.setQueuedTasks(state, [{ id: 't-2', status: 'blocked' }]);
    const resumed = dispatchState.endPause(state, 2500, {
      stoppedMembers: ['fake-member'],
      details: ['假成员（M5）：停下了在回的那一轮', '排队任务：写文档'],
    });
    expect(resumed.durationMs).toBe(1500);
    expect(resumed.message).toContain('停了不到 1 分钟');
    expect(resumed.message).toContain('期间停下了 1 个在干活的成员');
    expect(resumed.message).toContain('排队的 1 件没动');
    expect(resumed.details).toEqual(['假成员（M5）：停下了在回的那一轮', '排队任务：写文档']);
  });

  it('暂停恢复消息里计数为 0 的半句不写', async () => {
    const { dispatchState } = await loadModules();
    const state = dispatchState.createDispatchState();
    dispatchState.beginPause(state, 1000);
    dispatchState.setQueuedTasks(state, [{ id: 't-2', status: 'blocked' }]);
    const resumed = dispatchState.endPause(state, 2500, { stoppedMembers: [] });
    expect(resumed.message).toBe('已全部恢复，停了不到 1 分钟。排队的 1 件没动。');
    expect(resumed.message).not.toContain('0 个');
  });

  it('U14e-N5 派活状态不再导出死字段 pauseEvents', async () => {
    const { dispatchState } = await loadModules();
    const state = dispatchState.createDispatchState();
    dispatchState.beginPause(state, 1000);
    expect(dispatchState.viewState(state)).not.toHaveProperty('pauseEvents');
  });

  it('U14b-单成员暂停恢复提示按规格写成员名和时长', async () => {
    const { groupsState } = await loadModules();
    const state = groupsState.createGroupState();
    groupsState.beginMemberPause(state, '甲', 1000);
    const message = groupsState.endMemberPause(state, '甲', 2500)?.message ?? '';
    expect(message).toBe('甲已恢复，停了不到 1 分钟。');
    expect(message).not.toContain('其他成员照常干活');
  });

  const scriptPath = resolve(
    process.cwd(),
    '..',
    '..',
    '风',
    '数据',
    '我的',
    '技能',
    'dispatch',
    'scripts',
    '任务卡口吻检查.cjs',
  );
  const realScriptExists = existsSync(scriptPath);
  const realScriptTest = realScriptExists ? it : it.skip;
  realScriptTest(
    realScriptExists
      ? '真脚本口吻检查能放行平实中文派活'
      : `真脚本口吻检查（脚本不存在：${scriptPath}，跳过）`,
    async () => {
      const { tone } = await loadModules();
      const result = await tone.checkToneCard('请把甲文件里的说明改成简短中文，再回传结果。', {
        scriptPath,
        deps: {
          fs: {
            mkdir: async (path: string) => {
              await mkdir(path, { recursive: true });
            },
            writeText: async (path: string, text: string) => {
              await writeFile(path, text, 'utf8');
            },
            remove: async (path: string) => {
              await rm(path, { recursive: true, force: true });
            },
          },
          exec: {
            run: (command: string, args: string[]) => {
              const ran = spawnSync(command, args, { encoding: 'utf8' });
              return Promise.resolve({
                code: ran.status,
                stdout: ran.stdout ?? '',
                stderr: ran.stderr ?? '',
                timedOut: false,
              });
            },
          },
        },
      });
      expect(result).toMatchObject({ ok: true, skipped: false });
    },
  );

  it('契约层拒绝缺字段的决策门', async () => {
    const contracts = await import('../../packages/contracts/src/m9');
    expect(
      contracts.isSubmittableDecision({ options: [{ ...fullOption, reversible: undefined }] }),
    ).toBe(false);
    expect(contracts.isSubmittableDecision({ options: [fullOption] })).toBe(true);
  });

  it('契约层校验单个决策选项与推荐项', async () => {
    const contracts = await import('../../packages/contracts/src/m9');
    expect(contracts.parseDecisionOption(fullOption)).toMatchObject({ id: 'a' });
    expect(contracts.parseDecisionOption(null)).toBeNull();
    expect(contracts.parseDecisionOption({ ...fullOption, files: '甲文件' })).toBeNull();
    expect(
      contracts.isSubmittableDecision({
        options: [fullOption, { ...fullOption, id: 'b', recommended: true }],
      }),
    ).toBe(false);
    expect(
      contracts.isSubmittableDecision({
        options: [{ ...fullOption, confidence: 'unknown' }],
      }),
    ).toBe(false);
  });

  it('契约层校验派活状态与通知事件', async () => {
    const contracts = await import('../../packages/contracts/src/m9');
    const state = {
      paused: false,
      readOnly: false,
      readOnlyPending: false,
      readOnlyStoppedMembers: [],
      pauseStartedAt: null,
      queuedTasks: ['t-1'],
      operations: [],
      toneCheck: { scriptPath: 'tone.cjs', lastProblem: '' },
      mcpServerName: 'feng',
      decisionRejections: [],
    };
    expect(
      contracts.parseDispatchEvent({
        type: contracts.DISPATCH_STATE_EVENT,
        pluginId: 'dispatch',
        state,
      }),
    ).toMatchObject({ type: contracts.DISPATCH_STATE_EVENT });
    expect(
      contracts.parseDispatchEvent({
        type: contracts.DISPATCH_STATE_EVENT,
        pluginId: 'dispatch',
        state: { ...state, paused: 'no' },
      }),
    ).toBeNull();
    expect(
      contracts.parseDispatchEvent({
        type: contracts.DISPATCH_NOTICE_EVENT,
        pluginId: 'dispatch',
        kind: 'paused',
        message: '暂停了 100 毫秒',
        at: 1,
      }),
    ).toMatchObject({ kind: 'paused' });
    expect(
      contracts.parseDispatchEvent({
        type: contracts.DISPATCH_NOTICE_EVENT,
        pluginId: 'dispatch',
        kind: 'unknown',
        message: '暂停了 100 毫秒',
        at: 1,
      }),
    ).toBeNull();
    expect(
      contracts.parseDispatchEvent({
        type: contracts.DISPATCH_NOTICE_EVENT,
        pluginId: '',
        kind: 'paused',
        message: '暂停了 100 毫秒',
        at: 1,
      }),
    ).toBeNull();
  });

  it('契约层校验任务清单状态与日志事件', async () => {
    const contracts = await import('../../packages/contracts/src/m9');
    const log = {
      id: 'log-1',
      taskId: 't-1',
      sessionId: 's-1',
      kind: 'static_loaded',
      text: '静态层已装载',
      at: 1,
    };
    const task = {
      id: 't-1',
      title: '整理报告',
      groupId: 'g-1',
      memberIds: ['fake-a'],
      status: 'queued',
      sessionIds: ['s-1'],
      text: '中文说明',
      decisionId: null,
      createdAt: 1,
    };
    const decision = {
      id: 'gate-1',
      taskId: 't-1',
      question: '怎么改',
      status: 'open',
      options: [fullOption],
      selectedOptionId: null,
      createdAt: 1,
      submittable: true,
    };
    const usage = {
      groupId: 'g-1',
      day: '2026-11-19',
      memberId: 'fake-a',
      used: 10,
      size: 8192,
      cost: 0.01,
    };
    const boardState = {
      tasks: [task],
      decisions: [decision],
      contextLoads: [],
      logs: [log],
      usageByGroup: [usage],
      lastRecap: null,
    };
    expect(
      contracts.parseTaskBoardEvent({
        type: contracts.TASK_BOARD_LOG_EVENT,
        pluginId: 'task-board',
        log,
      }),
    ).toMatchObject({ type: contracts.TASK_BOARD_LOG_EVENT });
    expect(
      contracts.parseTaskBoardEvent({
        type: contracts.TASK_BOARD_LOG_EVENT,
        pluginId: 'task-board',
        log: { ...log, kind: 'unknown' },
      }),
    ).toBeNull();
    expect(
      contracts.parseTaskBoardEvent({
        type: contracts.TASK_BOARD_STATE_EVENT,
        pluginId: 'task-board',
        state: boardState,
      }),
    ).toMatchObject({ type: contracts.TASK_BOARD_STATE_EVENT });
    expect(
      contracts.parseTaskBoardEvent({
        type: contracts.TASK_BOARD_STATE_EVENT,
        pluginId: 'task-board',
        state: { ...boardState, tasks: [{ ...task, status: 'unknown' }] },
      }),
    ).toBeNull();
    expect(
      contracts.parseTaskBoardEvent({
        type: contracts.TASK_BOARD_STATE_EVENT,
        pluginId: 'task-board',
        state: { ...boardState, decisions: [{ ...decision, status: 'unknown' }] },
      }),
    ).toBeNull();
    expect(
      contracts.parseTaskBoardEvent({
        type: contracts.TASK_BOARD_STATE_EVENT,
        pluginId: 'task-board',
        state: { ...boardState, usageByGroup: [{ ...usage, used: 'many' }] },
      }),
    ).toBeNull();
  });
});
