// 覆盖：plugins/approvals plugins/dispatch plugins/dispatch-rules plugins/member-marvis plugins/task-board
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launchApp } from './helpers/appWindow';

type TestWindow = Window & {
  fengApp: Window['fengApp'] & {
    acpCommand(payload: { op: string; payload?: Record<string, unknown> }): Promise<unknown>;
    dispatchCommand(payload: Record<string, unknown>): Promise<unknown>;
    dispatchRulesCommand(payload: Record<string, unknown>): Promise<unknown>;
    approvalCommand(payload: Record<string, unknown>): Promise<unknown>;
    queryAudit(taskId?: string): Promise<readonly Record<string, unknown>[]>;
    controlPlugin(action: string, pluginId: string): Promise<unknown>;
  };
};

interface AcpEventProbe {
  readonly type: string;
  readonly memberId?: string;
  readonly sessionId?: string;
  readonly status?: string;
  readonly reason?: string;
}

interface WorktreeRowProbe {
  readonly taskId: string;
  readonly memberId: string;
  readonly worktreePath: string;
  readonly status: string;
}

interface WorktreeStateProbe {
  readonly op: string;
  readonly errors?: readonly string[];
  readonly rows: readonly WorktreeRowProbe[];
}

interface DecisionOptionProbe {
  readonly id: string;
  readonly files: readonly string[];
  readonly estimateMinutes: number;
  readonly reversible: boolean;
  readonly confidence: string;
  readonly recommended: boolean;
}

interface DecisionProbe {
  readonly id: string;
  readonly taskId: string;
  readonly status: string;
  readonly options: readonly DecisionOptionProbe[];
  readonly selectedOptionId: string | null;
}

interface ApprovalCardProbe {
  readonly taskId: string;
  readonly approvalId: string;
  readonly type?: string;
  readonly command: string;
  readonly status: string;
}

interface ApprovalStateProbe {
  readonly queue: readonly ApprovalCardProbe[];
}

interface AuditRowProbe {
  readonly actor: string;
  readonly kind: string;
  readonly taskId: string;
  readonly payload: Record<string, unknown>;
}

interface DebugState {
  readonly acpEvents: readonly AcpEventProbe[];
  readonly dispatchStates: readonly {
    readonly deferredTaskIds?: readonly string[];
  }[];
  readonly dispatchNotices: readonly { readonly kind: string; readonly message: string }[];
  readonly approvalStates: readonly ApprovalStateProbe[];
  readonly approvalDecisions: readonly { readonly approvalId: string; readonly allowed: boolean }[];
  readonly auditRows: readonly AuditRowProbe[];
  readonly taskBoardStates: readonly { readonly decisions: readonly DecisionProbe[] }[];
  readonly worktreeStates: readonly WorktreeStateProbe[];
}

function readDebug(electronApp: ElectronApplication): Promise<DebugState | undefined> {
  return electronApp.evaluate(
    () => (globalThis as typeof globalThis & { __fengAppDebug?: DebugState }).__fengAppDebug,
  );
}

async function dispatch(page: Page, payload: Record<string, unknown>): Promise<void> {
  await page.evaluate(async (command) => {
    await (window as unknown as TestWindow).fengApp.dispatchCommand(command);
  }, payload);
}

interface FakeRuleMember {
  readonly memberId: string;
  readonly maxConcurrent: number;
}

async function configureFakeMembers(page: Page, members: readonly FakeRuleMember[]): Promise<void> {
  await page.evaluate(async (fakeMembers) => {
    await (window as unknown as TestWindow).fengApp.dispatchRulesCommand({
      op: 'set',
      data: {
        members: fakeMembers.map((member) => ({
          memberId: member.memberId,
          enabled: true,
          tags: [],
          maxConcurrent: member.maxConcurrent,
          keepSession: true,
          modelSelectable: false,
        })),
        defaultMemberOrder: fakeMembers.map((member) => member.memberId),
      },
    });
  }, members);
}

async function acp(page: Page, op: string, payload: Record<string, unknown> = {}): Promise<void> {
  await page.evaluate(
    async ({ commandOp, commandPayload }) => {
      await (window as unknown as TestWindow).fengApp.acpCommand({
        op: commandOp,
        payload: commandPayload,
      });
    },
    { commandOp: op, commandPayload: payload },
  );
}

async function approval(
  page: Page,
  op: 'approve' | 'reject',
  approvalId: string,
  taskId: string,
): Promise<void> {
  await page.evaluate(
    async (payload) => {
      await (window as unknown as TestWindow).fengApp.approvalCommand(payload);
    },
    { op, approvalId, taskId, sessionId: taskId },
  );
  await page.evaluate(async (id) => {
    await (window as unknown as TestWindow).fengApp.queryAudit(id);
  }, taskId);
}

function git(repoPath: string, args: string[]): string {
  try {
    return execFileSync('git', args, {
      cwd: repoPath,
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
    });
  } catch (error) {
    const details = error as {
      stderr?: Buffer | string;
      stdout?: Buffer | string;
      message?: string;
    };
    const output = [details.stderr, details.stdout, details.message]
      .filter(Boolean)
      .map(String)
      .join('\n');
    throw new Error(`git ${args.join(' ')} 失败：${output}`, { cause: error });
  }
}

test('M12 三家成员各做一件活、并发上限、双方案合并', async () => {
  const { electronApp, page, dataDir } = await launchApp({ useTempDataDir: true });
  expect(dataDir).toBeTruthy();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.evaluate(async () => {
      await (window as unknown as TestWindow).fengApp.controlPlugin('plugin:load', 'acp-driver');
    });
    // 端到端里驱动给每个真成员都换成假成员（FENG_E2E_FAKE_MEMBERS），不用另配命令。
    await configureFakeMembers(page, [
      { memberId: 'claude', maxConcurrent: 2 },
      { memberId: 'codex', maxConcurrent: 1 },
      { memberId: 'feng', maxConcurrent: 1 },
      { memberId: 'fake-member', maxConcurrent: 1 },
    ]);

    const members = [
      { memberId: 'claude', taskId: 'm12-claude', sessionId: 'm12-claude' },
      { memberId: 'codex', taskId: 'm12-codex', sessionId: 'm12-codex' },
      { memberId: 'feng', taskId: 'm12-feng', sessionId: 'm12-feng' },
    ];
    for (const item of members) {
      await dispatch(page, {
        op: 'dispatch',
        taskId: item.taskId,
        sessionId: item.sessionId,
        memberId: item.memberId,
        title: `M12 ${item.memberId} 的活`,
        text: `请 ${item.memberId} 整理一份交接清单`,
      });
    }
    for (const item of members) {
      await expect
        .poll(async () => {
          const events = (await readDebug(electronApp))?.acpEvents ?? [];
          return events.some(
            (event) =>
              event.type === 'member/attention' &&
              event.reason === 'completed' &&
              event.sessionId === item.sessionId,
          );
        })
        .toBe(true);
    }

    for (const sessionId of ['m12-claude', 'm12-codex', 'm12-feng']) {
      await acp(page, 'close', { sessionId });
    }

    for (const sessionId of ['m12-limit-1', 'm12-limit-2']) {
      await dispatch(page, {
        op: 'dispatch',
        taskId: sessionId,
        sessionId,
        memberId: 'claude',
        title: '并发上限测试',
        text: '保持这个对话运行，用来测并发上限',
      });
      await expect
        .poll(async () => {
          const events = (await readDebug(electronApp))?.acpEvents ?? [];
          return events.some(
            (event) => event.type === 'acp/state' && event.sessionId === sessionId,
          );
        })
        .toBe(true);
    }
    await dispatch(page, {
      op: 'dispatch',
      taskId: 'm12-limit-3',
      sessionId: 'm12-limit-3',
      memberId: 'claude',
      title: '被排队的活',
      text: '这是第三个 Claude Code 对话，应当先排队',
    });
    // 第三个对话被挡住后留在队列里；提示文案在单元测试里逐字校验。
    await expect
      .poll(async () =>
        ((await readDebug(electronApp))?.dispatchStates ?? [])
          .at(-1)
          ?.deferredTaskIds?.includes('m12-limit-3'),
      )
      .toBe(true);

    await acp(page, 'close', { sessionId: 'm12-limit-1' });
    await expect
      .poll(async () => {
        const events = (await readDebug(electronApp))?.acpEvents ?? [];
        return events.some(
          (event) => event.type === 'acp/state' && event.sessionId === 'm12-limit-3',
        );
      })
      .toBe(true);

    for (const sessionId of ['m12-limit-2', 'm12-limit-3']) {
      await acp(page, 'close', { sessionId });
    }

    const repoPath = join(dataDir!, 'm12-repo');
    mkdirSync(repoPath, { recursive: true });
    git(repoPath, ['init', '-q']);
    git(repoPath, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
    git(repoPath, ['config', 'user.name', 'M12']);
    git(repoPath, ['config', 'user.email', 'm12@example.com']);
    writeFileSync(join(repoPath, 'README.md'), '# M12 模板\n');
    git(repoPath, ['add', '.']);
    git(repoPath, ['commit', '-q', '-m', 'init']);

    const dualTaskId = 'm12-dual';
    await dispatch(page, {
      op: 'dualDispatch',
      taskId: dualTaskId,
      memberIds: ['claude', 'codex'],
      repoPath,
      targetBranch: 'main',
      groupId: 'm12-group',
      title: '双方案整理同一份报告',
      text: '两家各写一版报告，然后由用户选一份',
    });
    let copies: readonly WorktreeRowProbe[] = [];
    await expect
      .poll(async () => {
        const states = (await readDebug(electronApp))?.worktreeStates ?? [];
        copies = states
          .flatMap((state) => state.rows)
          .filter((row) => row.taskId.startsWith(`${dualTaskId}-`));
        return copies.length >= 2;
      })
      .toBe(true);
    expect(new Set(copies.map((row) => row.memberId))).toEqual(new Set(['claude', 'codex']));
    const uniqueCopies = [...new Map(copies.map((row) => [row.memberId, row])).values()];
    for (const row of uniqueCopies) {
      mkdirSync(join(row.worktreePath, 'src'), { recursive: true });
      writeFileSync(
        join(row.worktreePath, 'src', `report-${row.memberId}.md`),
        `# ${row.memberId} 方案\n\n这版由 ${row.memberId} 整理。\n`,
      );
      git(row.worktreePath, ['add', '.']);
      git(row.worktreePath, ['commit', '-q', '-m', `m12 ${row.memberId}`]);
    }

    await dispatch(page, { op: 'compareDualPlans', taskId: dualTaskId });
    let decision: DecisionProbe | undefined;
    await expect
      .poll(async () => {
        const states = (await readDebug(electronApp))?.taskBoardStates ?? [];
        decision = states
          .flatMap((state) => state.decisions)
          .find((item) => item.taskId === dualTaskId && item.options.length === 2);
        return decision !== undefined;
      })
      .toBe(true);
    for (const option of decision!.options) {
      expect(option.files.length).toBeGreaterThan(0);
      expect(option.estimateMinutes).toBeGreaterThanOrEqual(0);
      expect(typeof option.reversible).toBe('boolean');
      expect(['certain', 'likely', 'unsure']).toContain(option.confidence);
    }
    expect(decision!.options.filter((option) => option.recommended)).toHaveLength(1);

    await dispatch(page, {
      op: 'resolveDecision',
      decisionId: decision!.id,
      optionId: 'claude',
    });
    await expect
      .poll(async () => {
        const states = (await readDebug(electronApp))?.worktreeStates ?? [];
        const rows = states.flatMap((state) => state.rows);
        return (
          rows.some((row) => row.taskId === `${dualTaskId}-claude` && row.status === 'merged') &&
          rows.some((row) => row.taskId === `${dualTaskId}-codex` && row.status === 'discarded')
        );
      })
      .toBe(true);
    const discarded = uniqueCopies.find((row) => row.memberId === 'codex');
    expect(discarded).toBeTruthy();
    expect(existsSync(discarded!.worktreePath)).toBe(false);
  } finally {
    await electronApp.close();
  }
});

test('M12 Marvis 假驱动完成一件活，确认卡批准和拒绝各走一遍', async () => {
  const { electronApp, page } = await launchApp({
    useTempDataDir: true,
    env: { FENG_MARVIS_FAKE: '1' },
  });
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    for (const pluginId of ['approvals', 'member-marvis']) {
      const loadedIds = await page.evaluate(async (id) => {
        const entries = await (window as unknown as TestWindow).fengApp.controlPlugin(
          'plugin:load',
          id,
        );
        return entries.map((entry) => entry.pluginId);
      }, pluginId);
      expect(loadedIds).toContain(pluginId);
    }

    await configureFakeMembers(page, [
      { memberId: 'marvis', maxConcurrent: 2 },
      { memberId: 'fake-member', maxConcurrent: 1 },
    ]);
    // 这条要的是「人点批准 / 人点拒绝」：自动确认（默认开）600ms 就会自己点掉同一张卡，
    // 点了之后卡被撤、卡状态不再是 pending，手工批准就成了空点（2026-12-12 抓到的现场就是这样）。
    await page.evaluate(() => window.fengApp.patchSettings({ 'autoConfirm.marvis': false }));

    await dispatch(page, {
      op: 'dispatch',
      taskId: 'm12-marvis-done',
      sessionId: 'm12-marvis-done',
      memberId: 'marvis',
      title: 'Marvis 整理交接清单',
      text: '确认-完成 整理交接清单',
    });
    await expect
      .poll(async () => {
        const events = (await readDebug(electronApp))?.acpEvents ?? [];
        return events.some(
          (event) =>
            event.type === 'member/attention' &&
            event.reason === 'completed' &&
            event.sessionId === 'm12-marvis-done',
        );
      })
      .toBe(true);

    const cases = [
      {
        taskId: 'm12-marvis-approve',
        text: '确认-批准 现在执行',
        op: 'approve' as const,
        choice: 'confirm',
      },
      {
        taskId: 'm12-marvis-reject',
        text: '确认-拒绝 先别执行',
        op: 'reject' as const,
        choice: 'cancel',
      },
    ];
    for (const item of cases) {
      await dispatch(page, {
        op: 'dispatch',
        taskId: item.taskId,
        sessionId: item.taskId,
        memberId: 'marvis',
        title: item.taskId,
        text: item.text,
      });
      let card: ApprovalCardProbe | undefined;
      await expect
        .poll(
          async () => {
            const states = (await readDebug(electronApp))?.approvalStates ?? [];
            card = states.flatMap((state) => state.queue).find((row) => row.taskId === item.taskId);
            return card !== undefined;
          },
          { timeout: 30_000 },
        )
        .toBe(true);
      expect(card!.type).toBe('marvis_confirm');
      expect(card!.command).toContain('选项：1. 确认；2. 取消');

      await approval(page, item.op, card!.approvalId, item.taskId);
      // 10 秒是这台机器上满负载时不够用的（t2216 起多套都撞过），决策事件要等成员续跑一轮。
      try {
        await expect
          .poll(
            async () => {
              const decisions = (await readDebug(electronApp))?.approvalDecisions ?? [];
              return decisions.some((decision) => decision.approvalId === card!.approvalId);
            },
            { timeout: 30_000 },
          )
          .toBe(true);
      } catch (error) {
        const dump = (await readDebug(electronApp)) as unknown as Record<string, unknown>;
        const path = test.info().outputPath(`m12-${item.taskId}-dump.json`);
        writeFileSync(
          path,
          JSON.stringify(
            {
              card,
              approvalStates: dump['approvalStates'],
              approvalDecisions: dump['approvalDecisions'],
            },
            null,
            2,
          ),
        );
        await test
          .info()
          .attach(`m12-${item.taskId}-dump`, { path, contentType: 'application/json' });
        throw error;
      }
      const rows = (await readDebug(electronApp))?.auditRows ?? [];
      const mine = rows.filter(
        (row) => row.taskId === item.taskId && row.actor === 'member-marvis',
      );
      expect(mine).toHaveLength(1);
      expect(mine[0]?.payload['choice']).toBe(item.choice);
    }
  } finally {
    await electronApp.close();
  }
});

test('E2E 派给 marvis 只到假驱动，真驱动一次都不构造', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    for (const pluginId of ['approvals', 'member-marvis']) {
      const loadedIds = await page.evaluate(async (id) => {
        const entries = await (window as unknown as TestWindow).fengApp.controlPlugin(
          'plugin:load',
          id,
        );
        return entries.map((entry) => entry.pluginId);
      }, pluginId);
      expect(loadedIds).toContain(pluginId);
    }
    await configureFakeMembers(page, [
      { memberId: 'marvis', maxConcurrent: 1 },
      { memberId: 'fake-member', maxConcurrent: 1 },
    ]);
    await dispatch(page, {
      op: 'dispatch',
      taskId: 'e2e-marvis-fake-only',
      sessionId: 'e2e-marvis-fake-only',
      memberId: 'marvis',
      title: 'E2E 只走假驱动',
      text: '确认-完成 不要碰真 Marvis',
    });
    await expect
      .poll(async () => {
        const events = (await readDebug(electronApp))?.acpEvents ?? [];
        return events.some(
          (event) =>
            event.type === 'member/attention' &&
            event.reason === 'completed' &&
            event.sessionId === 'e2e-marvis-fake-only',
        );
      })
      .toBe(true);
  } finally {
    await electronApp.close();
  }
});
