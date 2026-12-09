// 覆盖：plugins/dispatch plugins/task-board apps/ui/src/components/status
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launchApp } from './helpers/appWindow';

type TestWindow = Window & {
  fengApp: Window['fengApp'] & {
    acpCommand(payload: { op: string; payload?: Record<string, unknown> }): Promise<unknown>;
    dispatchCommand(payload: Record<string, unknown>): Promise<unknown>;
    dispatchRulesCommand(payload: Record<string, unknown>): Promise<unknown>;
    groupsCommand(payload: Record<string, unknown>): Promise<unknown>;
  };
};

interface TaskProbe {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly groupId: string;
  readonly memberIds: readonly string[];
  readonly decisionId: string | null;
}

interface DecisionProbe {
  readonly id: string;
  readonly taskId: string;
  readonly status: string;
  readonly submittable: boolean;
  readonly options: readonly unknown[];
}

interface TaskBoardStateProbe {
  readonly tasks: readonly TaskProbe[];
  readonly decisions: readonly DecisionProbe[];
  readonly contextLoads: readonly { readonly kind: string; readonly sessionId: string }[];
  readonly usageByGroup: readonly { readonly groupId: string; readonly used: number }[];
  readonly lastRecap: string | null;
}

interface GroupMessageProbe {
  readonly id: string;
  readonly text: string;
}

interface GroupsStateProbe {
  readonly activeGroupId: string;
  readonly sessions: readonly { readonly id: string; readonly title: string }[];
  readonly messages: readonly GroupMessageProbe[];
  /** 状态事件只带最新一页消息；listMessages 命令会把它刷新到这一页。 */
  readonly page?: { readonly messages?: readonly GroupMessageProbe[] };
}

interface DispatchStateProbe {
  readonly paused: boolean;
  readonly readOnly: boolean;
  readonly pauseStoppedRounds: number;
  readonly operations: readonly {
    readonly kind: string;
    readonly allowed: boolean;
    readonly approvalId: string;
  }[];
  readonly toneCheck: { readonly scriptPath: string; readonly lastProblem: string };
  readonly mcpServers: readonly { readonly name: string; readonly envKeys: readonly string[] }[];
}

interface ApprovalCardProbe {
  readonly approvalId: string;
  readonly command: string;
}

interface ApprovalStateProbe {
  readonly sessionId: string;
  readonly queue: readonly ApprovalCardProbe[];
}

interface DebugState {
  readonly groupStates: readonly GroupsStateProbe[];
  readonly dispatchStates: readonly DispatchStateProbe[];
  readonly dispatchNotices: readonly { readonly kind: string; readonly message: string }[];
  readonly taskBoardStates: readonly TaskBoardStateProbe[];
  readonly approvalStates: readonly ApprovalStateProbe[];
  readonly acpEvents: readonly {
    readonly type: string;
    readonly state?: {
      readonly sessionId?: string;
      readonly mcpServers?: readonly { readonly name: string }[];
    };
  }[];
  readonly notifications?: readonly Record<string, unknown>[];
  readonly realNotificationShowCount?: number;
}

function readDebug(electronApp: ElectronApplication): Promise<DebugState | undefined> {
  return electronApp.evaluate(
    () => (globalThis as typeof globalThis & { __fengAppDebug?: DebugState }).__fengAppDebug,
  );
}

async function dispatch(page: Page, op: string, payload: Record<string, unknown> = {}) {
  await page.evaluate(
    async ({ op: commandOp, payload: commandPayload }) => {
      await (window as unknown as TestWindow).fengApp.dispatchCommand({
        op: commandOp,
        ...commandPayload,
      });
    },
    { op, payload },
  );
}

/**
 * 点名派活前先把成员登记进派活规则名单：名单里没有的成员不进派活候选，
 * 没登记就点名派会被当场挡下、任务记成失败，等回话、等交回的断言全都等不到。
 */
async function registerMembers(page: Page, memberIds: readonly string[]): Promise<void> {
  await page.evaluate(async (ids) => {
    await (window as unknown as TestWindow).fengApp.dispatchRulesCommand({
      op: 'set',
      data: {
        members: ids.map((memberId) => ({
          memberId,
          enabled: true,
          tags: [],
          maxConcurrent: 1,
          keepSession: true,
          modelSelectable: true,
        })),
        assignmentRules: [],
        defaultMemberOrder: [...ids],
      },
    });
  }, memberIds);
}

async function acp(page: Page, op: string, payload: Record<string, unknown> = {}) {
  await page.evaluate(
    async ({ op: commandOp, payload: commandPayload }) => {
      await (window as unknown as TestWindow).fengApp.acpCommand({
        op: commandOp,
        payload: commandPayload,
      });
    },
    { op, payload },
  );
}

async function groups(page: Page, op: string, payload: Record<string, unknown> = {}) {
  await page.evaluate(
    async ({ op: commandOp, payload: commandPayload }) => {
      await (window as unknown as TestWindow).fengApp.groupsCommand({
        op: commandOp,
        ...commandPayload,
      });
    },
    { op, payload },
  );
}

function latestGroupState(debug: DebugState | undefined): GroupsStateProbe | undefined {
  return debug?.groupStates.at(-1);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

type McpRpc = Record<string, unknown>;

async function rpc(
  server: { handleMessage(message: McpRpc): Promise<McpRpc | null> },
  message: McpRpc,
): Promise<McpRpc | null> {
  return await server.handleMessage(message);
}

function toolValue(result: McpRpc | null): McpRpc {
  const value = result?.['result'];
  if (!isRecord(value) || !Array.isArray(value['content'])) {
    return {};
  }
  const content = value['content'] as readonly unknown[];
  const first: unknown = content[0];
  if (!isRecord(first) || typeof first['text'] !== 'string') {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(first['text']);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

async function createMcpMainBrain(page: Page, electronApp: ElectronApplication) {
  const { createMcpServer, SUPPORTED_PROTOCOL_VERSION, TOOL_NAMES } =
    await import('../../plugins/dispatch/mcp/core.mjs');
  const server = createMcpServer({
    sendCommand: async (command) => {
      const record = isRecord(command) ? command : {};
      const event = typeof record['event'] === 'string' ? record['event'] : '';
      const payload = isRecord(record['payload']) ? record['payload'] : {};
      if (event === 'dispatch/command') {
        const op = typeof payload['op'] === 'string' ? payload['op'] : 'dispatch';
        const commandPayload = { ...payload };
        delete commandPayload['op'];
        await dispatch(page, op, commandPayload).catch(() => undefined);
        // 回包照真管道的样子：各插件的状态快照，MCP 只从里面挑自己那件。
        return {
          states: {
            'dispatch/state': {
              state: {
                dispatchRecords: [],
                dispatchFailures: [],
                deferredTaskIds: [],
              },
            },
          },
        };
      }
      if (event === 'task-board/command') {
        const taskId = typeof payload['taskId'] === 'string' ? payload['taskId'] : '';
        await dispatch(page, 'state', { taskId }).catch(() => undefined);
        const task = taskOf(await readDebug(electronApp), taskId) ?? null;
        return {
          states: {
            'task-board/state': {
              state: { tasks: task === null ? [] : [task], decisions: [] },
            },
          },
        };
      }
      if (event === 'groups/command') {
        const commandPayload = { ...payload };
        delete commandPayload['op'];
        await dispatch(page, 'groupMessage', commandPayload).catch(() => undefined);
        return { ok: true };
      }
      throw new Error(`MCP 命令没有 e2e 路由：${event}`);
    },
  });
  const handshake = await rpc(server, {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: SUPPORTED_PROTOCOL_VERSION, capabilities: {}, clientInfo: {} },
  });
  expect(handshake?.['result']).toMatchObject({ protocolVersion: SUPPORTED_PROTOCOL_VERSION });
  expect(await rpc(server, { jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull();
  const listed = await rpc(server, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const tools =
    (listed?.['result'] as { tools?: readonly { name: string }[] } | undefined)?.tools ?? [];
  expect(tools.map((tool) => tool.name)).toEqual([...TOOL_NAMES]);
  return server;
}

function latestBoard(debug: DebugState | undefined): TaskBoardStateProbe | undefined {
  return debug?.taskBoardStates.at(-1);
}

function latestDispatch(debug: DebugState | undefined): DispatchStateProbe | undefined {
  return debug?.dispatchStates.at(-1);
}

function taskOf(debug: DebugState | undefined, taskId: string): TaskProbe | undefined {
  return latestBoard(debug)?.tasks.find((task) => task.id === taskId);
}

function noticeCount(debug: DebugState | undefined, kind: string): number {
  return (debug?.dispatchNotices ?? []).filter((notice) => notice.kind === kind).length;
}

function readLog(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
}

function processState(pid: number): string {
  const output = execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      `$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if ($null -eq $p) { 'GONE' } else { 'ALIVE' }`,
    ],
    { encoding: 'utf8' },
  );
  return output.trim();
}

test('M9 后端：假成员派活、决策门、交接、按群用量、暂停与全局只读', async () => {
  const { electronApp, page, dataDir } = await launchApp();
  const root = dataDir ?? '';
  const badScript = join(root, 'm9-tone-bad.cjs');
  const goodScript = join(root, 'm9-tone-good.cjs');
  const logA = join(root, 'm9-member-a.log');
  const logB = join(root, 'm9-member-b.log');
  const pausePid = join(root, 'm9-pause.pid');
  writeFileSync(badScript, "console.log('口吻不对：不要用标题'); process.exit(1);\n", 'utf8');
  writeFileSync(goodScript, 'process.exit(0);\n', 'utf8');
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.evaluate(async () => {
      await window.fengApp.controlPlugin('plugin:load', 'acp-driver');
    });
    await acp(page, 'ping');
    await expect
      .poll(async () => (await readDebug(electronApp))?.acpEvents.length ?? 0)
      .toBeGreaterThan(0);

    await registerMembers(page, ['fake-member']);
    await dispatch(page, 'configure', { toneCheckScript: badScript });
    await expect
      .poll(async () => latestDispatch(await readDebug(electronApp))?.toneCheck.scriptPath)
      .toBe(badScript);
    await dispatch(page, 'dispatch', {
      taskId: 'm9-tone-bad',
      title: '坏口吻任务',
      text: '# 这里不该有标题',
      groupId: 'm9-group',
      memberId: 'fake-member',
    });
    await expect
      .poll(async () => noticeCount(await readDebug(electronApp), 'tone_blocked'))
      .toBeGreaterThan(0);
    // c87146a 起没发出去的派活当场记失败、写清原因（等这件的人能收到），不再一声不吭不留记录。
    expect(taskOf(await readDebug(electronApp), 'm9-tone-bad')).toMatchObject({
      status: 'cancelled',
      failureReason: expect.stringContaining('口吻检查'),
    });

    await dispatch(page, 'configure', { toneCheckScript: goodScript });
    await expect
      .poll(async () => latestDispatch(await readDebug(electronApp))?.toneCheck.scriptPath)
      .toBe(goodScript);

    await dispatch(page, 'decision', {
      taskId: 'm9-decision-invalid',
      question: '怎么改？',
      options: [
        {
          id: 'a',
          label: '短版',
          estimateMinutes: 3,
          reversible: true,
          confidence: 'certain',
          recommended: true,
        },
      ],
    });
    await expect
      .poll(async () => noticeCount(await readDebug(electronApp), 'decision_invalid'))
      .toBeGreaterThan(0);
    expect(latestDispatch(await readDebug(electronApp))?.toneCheck.lastProblem ?? '').not.toContain(
      '口吻不对',
    );

    await dispatch(page, 'dispatch', {
      taskId: 'm9-task',
      title: '整理报告',
      text: '请把甲文件整理成简短中文，再回传结果。m9-e2e',
      groupId: 'm9-group',
      memberId: 'fake-member',
      sessionId: 'm9-session-a',
      logFile: logA,
      decision: {
        question: '报告写成什么样？',
        options: [
          {
            id: 'short',
            label: '短版',
            files: ['甲文件'],
            estimateMinutes: 3,
            reversible: true,
            confidence: 'certain',
            recommended: true,
          },
          {
            id: 'long',
            label: '长版',
            files: ['甲文件', '乙文件'],
            estimateMinutes: 12,
            reversible: false,
            confidence: 'likely',
            recommended: false,
          },
        ],
      },
    });
    await expect
      .poll(async () => taskOf(await readDebug(electronApp), 'm9-task')?.status)
      .toBe('blocked');
    await expect
      .poll(
        async () =>
          latestBoard(await readDebug(electronApp))?.decisions.find(
            (gate) => gate.taskId === 'm9-task',
          )?.submittable,
      )
      .toBe(true);

    await dispatch(page, 'dispatch', {
      taskId: 'm9-task-2',
      title: '第二件活',
      text: '顺手把乙文件也看一眼。m9-second',
      groupId: 'm9-group',
      memberId: 'fake-member',
      sessionId: 'm9-session-a',
      logFile: logA,
    });
    await expect.poll(() => readLog(logA)).toContain('第二件活');
    expect(
      (latestBoard(await readDebug(electronApp))?.contextLoads ?? []).filter(
        (log) => log.kind === 'static_loaded' && log.sessionId === 'm9-session-a',
      ),
    ).toHaveLength(1);
    await expect
      .poll(async () =>
        (await readDebug(electronApp))?.acpEvents.some(
          (event) =>
            event.type === 'acp/state' &&
            event.state?.mcpServers?.some((server) => server.name === 'feng') === true,
        ),
      )
      .toBe(true);

    const gate = latestBoard(await readDebug(electronApp))?.decisions.find(
      (item) => item.taskId === 'm9-task',
    );
    expect(gate?.id).toBeDefined();
    await dispatch(page, 'resolveDecision', {
      decisionId: gate?.id,
      optionId: 'short',
    });
    await expect.poll(() => readLog(logA)).toContain('整理报告');
    await expect
      .poll(async () => taskOf(await readDebug(electronApp), 'm9-task')?.status)
      .toBe('queued');

    await dispatch(page, 'handoff', {
      taskId: 'm9-task',
      title: '接着整理报告',
      memberId: 'fake-member',
      sessionId: 'm9-session-b',
      logFile: logB,
    });
    await expect.poll(() => readLog(logB)).toContain('前情提要：');
    expect(readLog(logB)).toContain('整理报告');
    await expect
      .poll(async () =>
        (latestBoard(await readDebug(electronApp))?.usageByGroup ?? []).some(
          (row) => row.groupId === 'm9-group' && row.used > 0,
        ),
      )
      .toBe(true);

    await dispatch(page, 'queue', {
      taskId: 'm9-queued',
      title: '排队不动的任务',
      groupId: 'm9-group',
      memberIds: ['fake-member'],
      text: '等恢复后再说。',
    });
    await expect
      .poll(async () => taskOf(await readDebug(electronApp), 'm9-queued')?.status)
      .toBe('queued');

    await acp(page, 'start', { pidFile: pausePid });
    await acp(page, 'prompt', { text: 'spawn 一个孙进程' });
    await expect
      .poll(() => {
        try {
          const parsed = JSON.parse(readFileSync(pausePid, 'utf8')) as { grand?: number };
          return typeof parsed.grand === 'number' ? parsed.grand : 0;
        } catch {
          return 0;
        }
      })
      .toBeGreaterThan(0);
    const grand = (JSON.parse(readFileSync(pausePid, 'utf8')) as { grand: number }).grand;
    expect(processState(grand)).toBe('ALIVE');

    await dispatch(page, 'pause');
    await expect.poll(async () => latestDispatch(await readDebug(electronApp))?.paused).toBe(true);
    await expect.poll(() => processState(grand), { timeout: 10000 }).toBe('GONE');
    expect((latestDispatch(await readDebug(electronApp))?.pauseStoppedRounds ?? 0) > 0).toBe(true);
    expect(taskOf(await readDebug(electronApp), 'm9-queued')?.status).toBe('queued');

    await dispatch(page, 'resume');
    await expect
      .poll(
        async () =>
          (await readDebug(electronApp))?.dispatchNotices.find(
            (notice) => notice.kind === 'resumed',
          )?.message ?? '',
      )
      .not.toBe('');
    const resumedNotice = (await readDebug(electronApp))?.dispatchNotices.find(
      (notice) => notice.kind === 'resumed',
    );
    expect(resumedNotice?.message).toContain('停了');
    expect(resumedNotice?.message).toContain('排队的');

    await dispatch(page, 'setReadOnly', { value: true });
    await expect
      .poll(async () => latestDispatch(await readDebug(electronApp))?.readOnly)
      .toBe(true);
    await dispatch(page, 'operation', { kind: 'read', command: 'type note.txt' });
    await expect
      .poll(async () => latestDispatch(await readDebug(electronApp))?.operations.at(-1)?.kind)
      .toBe('read');
    const beforeWrites =
      (await readDebug(electronApp))?.approvalStates
        .filter((state) => state.sessionId === 'm9-readonly')
        .at(-1)?.queue.length ?? 0;
    await dispatch(page, 'operation', {
      kind: 'write',
      command: 'write note.txt',
      sessionId: 'm9-readonly',
      taskId: 'm9-readonly-task',
    });
    await dispatch(page, 'operation', {
      kind: 'write',
      command: 'write other.txt',
      sessionId: 'm9-readonly',
      taskId: 'm9-readonly-task',
    });
    await expect
      .poll(async () => {
        const state = (await readDebug(electronApp))?.approvalStates
          .filter((item) => item.sessionId === 'm9-readonly')
          .at(-1);
        return state?.queue.length ?? 0;
      })
      .toBe(beforeWrites + 2);
    expect(
      (await readDebug(electronApp))?.approvalStates
        .filter((state) => state.sessionId === 'm9-readonly')
        .at(-1)
        ?.queue.some((card) => card.command === 'write note.txt'),
    ).toBe(true);

    // 测试启动下通知只进主进程调试列表，绝不调用真实 SystemNotification.show()。
    const finalDebug = await readDebug(electronApp);
    expect(Array.isArray(finalDebug?.notifications)).toBe(true);
    expect(finalDebug?.realNotificationShowCount ?? 1).toBe(0);
  } finally {
    await electronApp.close();
  }
});

test('M9 后端：主脑经 MCP 派活给两个成员并汇总群消息', async () => {
  const { electronApp, page, dataDir } = await launchApp();
  const root = dataDir ?? '';
  const logA = join(root, 'mcp-member-a.log');
  const logB = join(root, 'mcp-member-b.log');
  const toneLog = join(root, 'mcp-tone-check.log');
  const toneScript = join(root, 'mcp-tone-check.cjs');
  const taskA = 'mcp-task-a';
  const taskB = 'mcp-task-b';
  const memberA = 'fake';
  const memberB = 'fake-member';
  const groupId = 'm9-mcp-group';
  const sessionId = 'm9-mcp-summary-session';
  writeFileSync(
    toneScript,
    [
      "const fs = require('node:fs');",
      `fs.appendFileSync(${JSON.stringify(toneLog)}, 'mcp-tone-checked\\n');`,
      'process.exit(0);',
    ].join('\n'),
    'utf8',
  );
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.evaluate(async () => {
      await window.fengApp.controlPlugin('plugin:load', 'acp-driver');
    });
    await acp(page, 'ping');
    await expect
      .poll(async () => (await readDebug(electronApp))?.acpEvents.length ?? 0)
      .toBeGreaterThan(0);
    await groups(page, 'createGroup', { id: groupId, name: 'M9 MCP 汇总群' });
    await groups(page, 'createSession', { id: sessionId, appTitle: 'M9 MCP 汇总' });
    await registerMembers(page, [memberA, memberB]);
    await dispatch(page, 'configure', { toneCheckScript: toneScript });
    await expect
      .poll(async () => latestDispatch(await readDebug(electronApp))?.toneCheck.scriptPath)
      .toBe(toneScript);

    const server = await createMcpMainBrain(page, electronApp);
    const dispatchA = await rpc(server, {
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: {
        name: 'dispatch_task',
        arguments: {
          taskId: taskA,
          title: '甲成员的活',
          text: '甲成员请处理 mcp-a-unique：把甲文件说明改成简短中文。',
          groupId,
          memberId: memberA,
          sessionId: 'mcp-session-a',
          logFile: logA,
        },
      },
    });
    expect(dispatchA?.['result']).toBeDefined();
    const dispatchB = await rpc(server, {
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: {
        name: 'dispatch_task',
        arguments: {
          taskId: taskB,
          title: '乙成员的活',
          text: '乙成员请处理 mcp-b-unique：把乙文件说明改成简短中文。',
          groupId,
          memberId: memberB,
          sessionId: 'mcp-session-b',
          logFile: logB,
        },
      },
    });
    expect(dispatchB?.['result']).toBeDefined();

    await expect.poll(() => readLog(logA)).toContain('mcp-a-unique');
    await expect.poll(() => readLog(logB)).toContain('mcp-b-unique');

    const queryA = await rpc(server, {
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: { name: 'query_task', arguments: { taskId: taskA } },
    });
    const queryB = await rpc(server, {
      jsonrpc: '2.0',
      id: 13,
      method: 'tools/call',
      params: { name: 'query_task', arguments: { taskId: taskB } },
    });
    const queriedA = toolValue(queryA)['task'];
    const queriedB = toolValue(queryB)['task'];
    expect(isRecord(queriedA) ? queriedA['status'] : null).toBe('queued');
    expect(isRecord(queriedB) ? queriedB['status'] : null).toBe('queued');

    const board = latestBoard(await readDebug(electronApp));
    const boardA = board?.tasks.find((task) => task.id === taskA);
    const boardB = board?.tasks.find((task) => task.id === taskB);
    expect(boardA?.memberIds).toEqual([memberA]);
    expect(boardB?.memberIds).toEqual([memberB]);

    const summary = `汇总完成：${taskA}（甲）与 ${taskB}（乙）都已由假成员处理。`;
    await rpc(server, {
      jsonrpc: '2.0',
      id: 14,
      method: 'tools/call',
      params: {
        name: 'send_group_message',
        arguments: { sessionId, groupId, text: summary },
      },
    });
    // 群状态事件只带最新一页消息（page），整份 messages 只在 listMessages 命令回包里；
    // 先按会话号拉一页，再在这一页里找主助手发来的那句。
    await groups(page, 'listMessages', { sessionId });
    await expect
      .poll(async () => {
        await groups(page, 'listMessages', { sessionId });
        return (latestGroupState(await readDebug(electronApp))?.page?.messages ?? []).some(
          (message) => message.text === summary,
        );
      })
      .toBe(true);

    const toneText = readLog(toneLog);
    expect(toneText.split('mcp-tone-checked').length - 1).toBeGreaterThanOrEqual(2);
  } finally {
    await electronApp.close();
  }
});
