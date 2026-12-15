import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  BUTLER_COMMAND_OPS,
  DISPATCH_RULES_COMMAND_OPS,
  GEMINI_BRIDGE_COMMAND_OPS,
  HEALTH_COMMAND_OPS,
  isButlerCommandOp,
  isDispatchRulesCommandOp,
  isGeminiBridgeCommandOp,
  isHealthCommandOp,
  isMemberFengCommandOp,
  isTaskBoardCommandOp,
  isTaskCenterUserAction,
  taskCenterUserInput,
  TASK_CENTER_REPORT_KINDS,
  TASK_CENTER_USER_ACTIONS,
  MEMBER_FENG_COMMAND_OPS,
  TASK_BOARD_COMMAND_OPS,
} from './plugin-command-whitelist';
import { SCHEDULE_COMMAND_OPS } from '@feng/contracts';

const preloadSource = readFileSync(
  fileURLToPath(new URL('../preload.ts', import.meta.url)),
  'utf8',
);
const mainSource = readFileSync(fileURLToPath(new URL('../main.ts', import.meta.url)), 'utf8');

describe('派活规则命令白名单', () => {
  it.each(DISPATCH_RULES_COMMAND_OPS)('放行白名单指令：%s', (op) => {
    expect(isDispatchRulesCommandOp(op)).toBe(true);
  });

  it.each(['', 'GET', 'get-all', 'plan:dry', 'schedule-add', 1, null, undefined, {}, []])(
    '拦掉白名单外指令：%s',
    (op) => {
      expect(isDispatchRulesCommandOp(op)).toBe(false);
    },
  );

  it('插件契约声明的四个指令与外壳白名单一致', () => {
    expect([...DISPATCH_RULES_COMMAND_OPS]).toEqual(['get', 'set', 'plan', 'preflight']);
  });
});

describe('管家命令白名单', () => {
  it.each(BUTLER_COMMAND_OPS)('放行白名单指令：%s', (op) => {
    expect(isButlerCommandOp(op)).toBe(true);
  });

  it.each(['', 'ASK', 'confirm-all', 'cancel:all', 'state', 'summary', 1, null, undefined, {}, []])(
    '拦掉白名单外指令：%s',
    (op) => {
      expect(isButlerCommandOp(op)).toBe(false);
    },
  );

  it('只放 ask/confirm/cancel 三个指令', () => {
    expect([...BUTLER_COMMAND_OPS]).toEqual(['ask', 'confirm', 'cancel']);
  });
});

describe('外壳注册的转发通道', () => {
  it('主进程注册了两条新通道并带上来源校验', () => {
    expect(mainSource).toContain(
      "const HOST_DISPATCH_RULES_COMMAND_CHANNEL = 'host:dispatch-rules-command';",
    );
    expect(mainSource).toContain("const HOST_BUTLER_COMMAND_CHANNEL = 'host:butler-command';");
    expect(mainSource).toContain('isDispatchRulesCommandOp(op)');
    expect(mainSource).toContain('isButlerCommandOp(op)');
    expect(mainSource).toContain('DISPATCH_RULES_COMMAND_EVENT');
  });

  it('preload 暴露了对应的两个转发方法', () => {
    expect(preloadSource).toContain('dispatchRulesCommand:');
    expect(preloadSource).toContain("ipcRenderer.invoke('host:dispatch-rules-command'");
    expect(preloadSource).toContain('butlerCommand:');
    expect(preloadSource).toContain("ipcRenderer.invoke('host:butler-command'");
  });

  it('外壳的定时任务白名单和契约 SCHEDULE_COMMAND_OPS 逐条对上（含立即跑一次、改任务）', () => {
    expect(SCHEDULE_COMMAND_OPS).toContain('schedule-run-now');
    expect(SCHEDULE_COMMAND_OPS).toContain('schedule-update');
    for (const op of SCHEDULE_COMMAND_OPS) {
      expect(mainSource).toContain(`'${op}',`);
    }
  });
});

describe('体检命令白名单', () => {
  it('只放重查和取最近一份两个指令', () => {
    expect([...HEALTH_COMMAND_OPS]).toEqual(['runHealthCheck', 'latest']);
    for (const op of ['', 'run', 'clear', null, undefined]) {
      expect(isHealthCommandOp(op)).toBe(false);
    }
  });

  it('主进程注册了通道并带来源校验，preload 暴露了转发方法', () => {
    expect(mainSource).toContain("const HOST_HEALTH_COMMAND_CHANNEL = 'host:health-command';");
    expect(mainSource).toContain('isHealthCommandOp(op)');
    expect(preloadSource).toContain('healthCommand:');
    expect(preloadSource).toContain("ipcRenderer.invoke('host:health-command'");
  });
});

describe('任务中心命令白名单', () => {
  it('界面只能要快照，任务中心里能发新任务、取消、放回排队、重新打开、翻已结束、开关自动派给成员、处置看门狗预警', () => {
    expect([...TASK_BOARD_COMMAND_OPS]).toEqual([
      'state',
      'center',
      'exportHandoff',
      'deliveryFile',
    ]);
    for (const op of ['queue', 'accept', 'finish', 'handoff', 'delivery', '', null]) {
      expect(isTaskBoardCommandOp(op)).toBe(false);
    }
    expect([...TASK_CENTER_USER_ACTIONS]).toEqual([
      'state',
      'publish',
      'cancel',
      'reassign',
      'reopen',
      'finishedPage',
      'watchDecision',
      'report',
      'release',
      'lookup',
    ]);
    for (const action of ['edit', 'accept', 'reject', 'claim', 'submit', '']) {
      expect(isTaskCenterUserAction(action)).toBe(false);
    }
  });

  it('「工作统计与导出」三个按钮发的 report 放行，别的写操作没顺手放进来', () => {
    expect(isTaskCenterUserAction('report')).toBe(true);
    // 只放这一种只读导出：任务中心里改任务的写动作仍在外壳这一层就拒掉。
    for (const action of ['edit', 'accept', 'reject', 'approveProposal', 'requeue', 'submit']) {
      expect(isTaskCenterUserAction(action)).toBe(false);
    }
  });

  it('「接着派」和「查已结束详情」在外壳放行，改任务的动作仍不放行', () => {
    expect(isTaskCenterUserAction('release')).toBe(true);
    expect(isTaskCenterUserAction('lookup')).toBe(true);
    for (const action of ['edit', 'accept', 'reject', 'requeue', 'claim', 'submit']) {
      expect(isTaskCenterUserAction(action)).toBe(false);
    }
  });

  it('接着派只收任务编号；查已结束详情只收编号表、限 200 个，其他字段和身份都丢掉', () => {
    expect(
      taskCenterUserInput('release', {
        taskId: ' t-1 ',
        reason: '接着做',
        actor: 'user',
        role: 'user',
        memberId: 'm1',
      }),
    ).toEqual({ taskId: 't-1' });
    expect(taskCenterUserInput('release', { taskId: 123 })).toEqual({});
    expect(taskCenterUserInput('release', {})).toEqual({});

    const ids = Array.from({ length: 205 }, (_, index) => 't' + index);
    expect(
      taskCenterUserInput('lookup', {
        taskIds: [' t-1 ', '', 't-2', 7, ...ids],
        taskId: 't-x',
        page: 3,
        actor: 'user',
        role: 'scheduler',
      }),
    ).toEqual({ taskIds: ['t-1', 't-2', ...ids.slice(0, 198)] });
    expect(taskCenterUserInput('lookup', { taskIds: [' ', 7, null] })).toEqual({});
    expect(taskCenterUserInput('lookup', { taskIds: 't-1' })).toEqual({});
    expect(taskCenterUserInput('lookup', {})).toEqual({});
  });

  it('主进程拒绝时照白名单列可做的动作，新增动作不用另改文案', () => {
    expect(mainSource).toContain(
      "'任务中心里界面能做的只有：' + TASK_CENTER_USER_ACTIONS.join('、')",
    );
    expect(mainSource).toContain('TASK_CENTER_USER_ACTIONS,');
  });

  it('导出报告的载荷只收 kind，三种之外不带下去，文件名和身份丢掉', () => {
    for (const kind of TASK_CENTER_REPORT_KINDS) {
      expect(
        taskCenterUserInput('report', {
          kind,
          filename: '风-全部任务汇总.md',
          path: 'D:/导出',
          actor: 'scheduler',
          role: 'user',
          memberId: 'm1',
        }),
      ).toEqual({ kind });
    }
    expect(taskCenterUserInput('report', { kind: 'writeFile' })).toEqual({});
    expect(taskCenterUserInput('report', {})).toEqual({});
    expect(taskCenterUserInput('report', 'diary')).toEqual({});
  });

  it('资料包导出和交付文件两条命令对界面放行', () => {
    expect(isTaskBoardCommandOp('exportHandoff')).toBe(true);
    expect(isTaskBoardCommandOp('deliveryFile')).toBe(true);
  });

  it('主进程转任务中心动作时自己拼载荷、不带身份，界面冒充不了调度', () => {
    expect(mainSource).toContain('isTaskCenterUserAction(action)');
    expect(mainSource).toMatch(/op: 'center',\s*action,/u);
    expect(mainSource).toContain("input: taskCenterUserInput(action, payload['input'])");
  });

  it('任务中心界面载荷按动作只挑白名单字段，别的字段一律丢掉', () => {
    expect(
      taskCenterUserInput('publish', {
        title: '  写周报  ',
        goal: '  汇总本周情况 ',
        actor: 'marvis',
        role: 'planner',
        memberId: 'm1',
      }),
    ).toEqual({ title: '写周报', goal: '汇总本周情况' });

    expect(
      taskCenterUserInput('cancel', { taskId: 't-1', reason: ' 不需要了 ', assignee: '二号' }),
    ).toEqual({ taskId: 't-1', reason: '不需要了' });

    expect(
      taskCenterUserInput('reassign', { taskId: 't-2', memberId: 'm9', actor: 'user' }),
    ).toEqual({ taskId: 't-2' });

    expect(taskCenterUserInput('reopen', { taskId: 't-3', reason: '重新来' })).toEqual({
      taskId: 't-3',
    });

    expect(taskCenterUserInput('finishedPage', { page: '三', pageSize: -5 })).toEqual({
      page: 1,
      pageSize: 20,
    });
    expect(taskCenterUserInput('finishedPage', { page: 0, pageSize: 0 })).toEqual({
      page: 1,
      pageSize: 20,
    });
    expect(taskCenterUserInput('finishedPage', { page: 5000, pageSize: 99 })).toEqual({
      page: 1000,
      pageSize: 50,
    });

    expect(
      taskCenterUserInput('watchDecision', {
        taskId: ' t-4 ',
        decision: 'stop_session',
        requeue: true,
        extendMs: 600000,
        guidance: '先别跑了',
        actor: 'scheduler',
      }),
    ).toEqual({ taskId: 't-4', decision: 'stop_session', requeue: true });
    expect(
      taskCenterUserInput('watchDecision', { taskId: 't-5', decision: 'kill', requeue: 'yes' }),
    ).toEqual({ taskId: 't-5' });

    expect(taskCenterUserInput('state', { memberId: 'm1' })).toEqual({});
    // 「自动派给成员」开关已去掉：界面发 pause、resume 主进程不再转。
    expect(isTaskCenterUserAction('pause')).toBe(false);
    expect(isTaskCenterUserAction('resume')).toBe(false);
  });

  it('主进程注册了通道并带来源校验，preload 暴露了转发方法', () => {
    expect(mainSource).toContain(
      "const HOST_TASK_BOARD_COMMAND_CHANNEL = 'host:task-board-command';",
    );
    expect(mainSource).toContain('isTaskBoardCommandOp(op)');
    expect(preloadSource).toContain('taskBoardCommand:');
    expect(preloadSource).toContain("ipcRenderer.invoke('host:task-board-command'");
  });
});

describe('风成员命令白名单', () => {
  it('只放提示词的读、改一段、恢复默认、回到上一版，和 MCP 服务器的列出、开关', () => {
    const ops = ['get', 'set', 'reset', 'restore', 'mcpGet', 'mcpSet'];
    expect([...MEMBER_FENG_COMMAND_OPS]).toEqual(ops);
    for (const op of ops) {
      expect(isMemberFengCommandOp(op)).toBe(true);
    }
    for (const op of ['delete', 'clear', '', null, undefined]) {
      expect(isMemberFengCommandOp(op)).toBe(false);
    }
  });

  it('主进程注册了通道并带来源校验，preload 暴露了转发方法', () => {
    expect(mainSource).toContain(
      "const HOST_MEMBER_FENG_COMMAND_CHANNEL = 'host:member-feng-command';",
    );
    expect(mainSource).toContain('isMemberFengCommandOp(op)');
    expect(mainSource).toContain('MEMBER_FENG_COMMAND_EVENT');
    expect(preloadSource).toContain('memberFengCommand:');
    expect(preloadSource).toContain("ipcRenderer.invoke('host:member-feng-command'");
  });
});

describe('Gemini 桥接命令白名单', () => {
  it('界面只放行 status 和「用完删掉会话」开关，问话与回执不放行', () => {
    expect([...GEMINI_BRIDGE_COMMAND_OPS]).toEqual(['status', 'set-keep-chats']);
    expect(isGeminiBridgeCommandOp('status')).toBe(true);
    expect(isGeminiBridgeCommandOp('set-keep-chats')).toBe(true);
    for (const op of ['ask', 'result', '', 'STATUS', null, undefined, {}, []]) {
      expect(isGeminiBridgeCommandOp(op)).toBe(false);
    }
  });

  it('主进程注册了通道并带来源校验，preload 暴露了转发方法', () => {
    expect(mainSource).toContain(
      "const HOST_GEMINI_BRIDGE_COMMAND_CHANNEL = 'host:gemini-bridge-command';",
    );
    expect(mainSource).toContain('isGeminiBridgeCommandOp(op)');
    expect(mainSource).toContain('GEMINI_BRIDGE_COMMAND_EVENT');
    expect(preloadSource).toContain('geminiBridgeCommand:');
    expect(preloadSource).toContain("ipcRenderer.invoke('host:gemini-bridge-command'");
  });
});
