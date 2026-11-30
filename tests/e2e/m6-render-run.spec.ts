// 覆盖：plugins/render-run
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launchApp } from './helpers/appWindow';

type TestWindow = Window & {
  fengApp: Window['fengApp'] & {
    acpCommand(payload: { op: string; payload?: Record<string, unknown> }): Promise<unknown>;
    renderRunCommand(payload: { op: string; payload?: Record<string, unknown> }): Promise<unknown>;
  };
};

interface RenderBarProbe {
  readonly kind: string;
  readonly body: string;
  readonly raw: string;
  readonly collapsed: boolean;
}

interface RenderStateProbe {
  readonly sessionId: string;
  readonly bars: readonly RenderBarProbe[];
  readonly grouped: Record<string, number>;
  readonly restoreMenu: readonly { readonly mode: string; readonly checkpointId: string }[];
  readonly restores: readonly {
    readonly id: string;
    readonly mode: string;
    readonly round: number;
  }[];
  readonly steps: readonly {
    readonly id: string;
    readonly runs: number;
    readonly status: string;
  }[];
  readonly determinacy: string;
  readonly summary: string;

  readonly checkpoints: readonly { readonly id: string; readonly round: number }[];
  readonly acp: { readonly round: number; readonly code: string } | null;
}

interface AcpEventProbe {
  readonly type: string;
  readonly mode?: string;
  readonly round?: number;
  readonly state?: { readonly round: number; readonly code: string };
}

interface DebugState {
  readonly acpEvents: readonly AcpEventProbe[];
  readonly renderRunStates: readonly RenderStateProbe[];
}

function readDebug(electronApp: ElectronApplication): Promise<DebugState | undefined> {
  return electronApp.evaluate(
    () =>
      (
        globalThis as typeof globalThis & {
          __fengAppDebug?: DebugState;
        }
      ).__fengAppDebug,
  );
}

async function acpCommand(
  page: Page,
  op: string,
  payload: Record<string, unknown> = {},
): Promise<void> {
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

async function renderRunCommand(
  page: Page,
  op: string,
  payload: Record<string, unknown> = {},
): Promise<void> {
  await page.evaluate(
    async ({ op: commandOp, payload: commandPayload }) => {
      await (window as unknown as TestWindow).fengApp.renderRunCommand({
        op: commandOp,
        payload: commandPayload,
      });
    },
    { op, payload },
  );
}

async function lastRenderState(
  electronApp: ElectronApplication,
  sessionId: string,
): Promise<RenderStateProbe | undefined> {
  const states = (await readDebug(electronApp))?.renderRunStates ?? [];
  for (let index = states.length - 1; index >= 0; index -= 1) {
    const state = states[index];
    if (state?.sessionId === sessionId) {
      return state;
    }
  }
  return undefined;
}

function readLog(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
}

const SESSION = 'm6-session';

test('M6 render-run 用 M5 假成员跑通七类事件、排队插话、三种还原与按步重跑', async () => {
  test.setTimeout(120000);
  const { electronApp, page, dataDir } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    expect(dataDir).toBeDefined();
    const logFile = join(dataDir ?? '', 'm6-fake-agent.log');

    // 驱动拉起成员时从注册表取 M5 假成员启动参数；日志路径经 payload 传给假成员。
    await acpCommand(page, 'start', { sessionId: SESSION, logFile });
    await expect
      .poll(async () => (await lastRenderState(electronApp, SESSION))?.acp?.round, {
        timeout: 15000,
      })
      .toBe(0);

    // 一轮提示：假成员按 m6-kinds 标记发出七类更新。
    await acpCommand(page, 'prompt', { sessionId: SESSION, text: 'm6-kinds compact 第一轮' });
    await expect
      .poll(
        async () => {
          const state = await lastRenderState(electronApp, SESSION);
          return Object.values(state?.grouped ?? {}).every((count) => count >= 1);
        },
        { timeout: 15000 },
      )
      .toBe(true);

    const seven = await lastRenderState(electronApp, SESSION);
    for (const kind of [
      'message',
      'thought',
      'tool_call',
      'plan',
      'config',
      'usage',
      'compaction',
    ]) {
      expect(seven?.grouped[kind]).toBeGreaterThanOrEqual(1);
    }
    // 原始输出默认收起。
    expect(seven?.bars.length).toBeGreaterThanOrEqual(7);
    expect(seven?.bars.every((bar) => bar.collapsed === true)).toBe(true);

    // 附件随你那句话一起走、路径由宿主直接打开，见 m6-s19b-ui 与 m8-s26-preview。

    // 排队等发归群服务（按群会话排），见 m6-s19b-ui 与 tests/unit/s19-queue.test.ts。

    // 三种还原各走通一次，并断言状态回退。
    await acpCommand(page, 'checkpoints', { sessionId: SESSION });
    await expect
      .poll(async () => (await lastRenderState(electronApp, SESSION))?.restoreMenu.length ?? 0, {
        timeout: 15000,
      })
      .toBeGreaterThanOrEqual(3);
    const beforeRestore = await lastRenderState(electronApp, SESSION);
    const checkpoint = beforeRestore?.checkpoints[0];
    expect(checkpoint).toBeDefined();
    const checkpointId = checkpoint?.id ?? '';

    for (const mode of ['code', 'conversation', 'both']) {
      await renderRunCommand(page, 'restore', { sessionId: SESSION, id: checkpointId, mode });
      await expect
        .poll(
          async () =>
            (await lastRenderState(electronApp, SESSION))?.restores.some(
              (entry) => entry.mode === mode,
            ) ?? false,
          { timeout: 15000 },
        )
        .toBe(true);
      await expect
        .poll(
          async () =>
            (await readDebug(electronApp))?.acpEvents.some(
              (event) => event.type === 'checkpoint/restored' && event.mode === mode,
            ) ?? false,
          { timeout: 15000 },
        )
        .toBe(true);
    }
    const restored = (await lastRenderState(electronApp, SESSION))?.restores ?? [];
    expect(restored).toHaveLength(3);
    expect(new Set(restored.map((entry) => entry.mode))).toEqual(
      new Set(['code', 'conversation', 'both']),
    );
    expect(restored.some((entry) => entry.round <= 1)).toBe(true);
    // 代码和对话回到第一个检查点；轮次是每一轮的编号，不跟着回退
    await expect
      .poll(async () => (await lastRenderState(electronApp, SESSION))?.acp, { timeout: 15000 })
      .toMatchObject({ code: 'code-0', conversationLength: 0 });
    expect((await lastRenderState(electronApp, SESSION))?.acp?.round).toBeGreaterThan(0);

    // 失败步改参数重跑：只让该步多一次调用（假成员日志里目标标记恰好一次）。
    await renderRunCommand(page, 'recordStep', {
      sessionId: SESSION,
      step: { id: 'step-alpha', status: 'failed', params: { text: '旧参数' } },
    });
    await renderRunCommand(page, 'rerun', {
      sessionId: SESSION,
      stepId: 'step-alpha',
      patch: { text: 'NEW-STEP-ALPHA' },
    });
    await expect
      .poll(() => readLog(logFile).includes('NEW-STEP-ALPHA'), { timeout: 15000 })
      .toBe(true);
    const rerunLines = readLog(logFile)
      .split('\n')
      .filter((line) => line.includes('NEW-STEP-ALPHA'));
    expect(rerunLines).toHaveLength(1);
    const stepState = await lastRenderState(electronApp, SESSION);
    const step = stepState?.steps.find((entry) => entry.id === 'step-alpha');
    expect(step?.runs).toBe(1);
    expect(step?.status).toBe('ok');

    // 确定性标记：拿不准时摘要只说事实（三档界面标记另见 m6-s18-determinacy.spec.ts）。
    await renderRunCommand(page, 'determinacy', {
      sessionId: SESSION,
      level: 'uncertain',
      summary: '这一步不确定',
    });
    await expect
      .poll(async () => (await lastRenderState(electronApp, SESSION))?.summary ?? '', {
        timeout: 15000,
      })
      .toContain('没核实');
  } finally {
    await acpCommand(page, 'close', { sessionId: SESSION }).catch(() => undefined);
    await electronApp.close();
  }
});
