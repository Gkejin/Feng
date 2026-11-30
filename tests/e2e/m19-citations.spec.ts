// 覆盖：plugins/memory plugins/render-run
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launchApp } from './helpers/appWindow';

type TestWindow = Window & {
  fengApp: Window['fengApp'] & {
    memoryCommand(payload: Record<string, unknown>): Promise<unknown>;
    acpCommand(payload: { op: string; payload?: Record<string, unknown> }): Promise<unknown>;
  };
};

interface CitationProbe {
  readonly blockId: string;
  readonly from: number | null;
  readonly to: number | null;
  readonly version?: number | string;
  readonly title?: string;
  readonly scope?: string;
  readonly groupId?: string;
  readonly memberId?: string;
}

interface OpenedCitationProbe {
  readonly ok: boolean;
  readonly message: string;
  readonly blockId: string;
  readonly text: string;
  readonly title: string;
  readonly scope: string;
  readonly version: number | string | null;
  readonly expectedVersion: number | string | null;
}

interface MemoryStateProbe {
  readonly op: string;
  readonly block?: { readonly id: string; readonly version: number };
  readonly composition?: string;
  readonly blocks: readonly { readonly id: string }[];
}

interface RenderBarProbe {
  readonly kind: string;
  readonly body: string;
  readonly raw: string;
  readonly citations?: readonly CitationProbe[];
}

interface RenderStateProbe {
  readonly sessionId: string;
  readonly bars: readonly RenderBarProbe[];
  readonly acp: { readonly round: number; readonly code: string } | null;
}

interface DebugState {
  readonly memoryStates: readonly MemoryStateProbe[];
  readonly renderRunStates: readonly RenderStateProbe[];
}

function readDebug(electronApp: ElectronApplication): Promise<DebugState | undefined> {
  return electronApp.evaluate(
    () => (globalThis as typeof globalThis & { __fengAppDebug?: DebugState }).__fengAppDebug,
  );
}

async function memory(page: Page, payload: Record<string, unknown>): Promise<void> {
  await page.evaluate(async (command) => {
    await (window as unknown as TestWindow).fengApp.memoryCommand(command);
  }, payload);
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

async function readOpenedCitation(
  electronApp: ElectronApplication,
  blockId: string,
): Promise<OpenedCitationProbe | undefined> {
  const state = (await readDebug(electronApp))?.memoryStates.find(
    (item) => item.op === 'openCitation',
  );
  if (!state?.composition) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(state.composition) as OpenedCitationProbe;
    return parsed.blockId === blockId ? parsed : undefined;
  } catch {
    return undefined;
  }
}

const SESSION = 'm19-citations-session';
const CITED_TEXT = '引用这两行：[记忆:mb-1#L1-2]';
const ORIGINAL = '第一行原文\n第二行原文\n第三行原文';

test('M19 假成员回答带引用，结果块记版本，按引用取回原文', async () => {
  test.setTimeout(120000);
  const { electronApp, page, dataDir } = await launchApp({
    env: { FAKE_AGENT_CITATION_REPLY: CITED_TEXT },
  });
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    expect(dataDir).toBeDefined();

    await memory(page, {
      op: 'write',
      scope: 'group',
      groupId: 'g-m19-e2e',
      memberId: '',
      label: '原文',
      content: ORIGINAL,
      expectedVersion: 0,
      actor: 'u-m19-e2e',
    });
    await expect
      .poll(
        async () =>
          (await readDebug(electronApp))?.memoryStates.find((state) => state.op === 'write')?.block
            ?.id ?? '',
      )
      .toBe('mb-1');
    const written = (await readDebug(electronApp))!.memoryStates.find(
      (state) => state.op === 'write',
    )!;
    const blockId = written.block!.id;

    const logFile = join(dataDir ?? '', 'm19-fake-agent.log');
    await acpCommand(page, 'start', { sessionId: SESSION, logFile });
    await expect
      .poll(async () => (await lastRenderState(electronApp, SESSION))?.acp?.round, {
        timeout: 15000,
      })
      .toBe(0);
    await acpCommand(page, 'prompt', { sessionId: SESSION, text: 'm19-citations' });

    await expect
      .poll(
        async () =>
          (await lastRenderState(electronApp, SESSION))?.bars.some(
            (bar) => bar.citations?.some((citation) => citation.blockId === blockId) ?? false,
          ) ?? false,
        { timeout: 15000 },
      )
      .toBe(true);
    const state = (await lastRenderState(electronApp, SESSION))!;
    const bar = state.bars.find((item) => item.body.includes(blockId))!;
    const citation = bar.citations!.find((item) => item.blockId === blockId)!;
    expect(bar.body).toContain(CITED_TEXT);
    expect(citation).toMatchObject({
      blockId,
      from: 1,
      to: 2,
      version: 1,
      title: '原文',
      scope: 'group',
      groupId: 'g-m19-e2e',
    });

    await memory(page, {
      op: 'openCitation',
      blockId,
      from: citation.from,
      to: citation.to,
      version: citation.version,
      label: citation.title,
      scope: citation.scope,
      groupId: citation.groupId,
      memberId: citation.memberId,
    });
    await expect
      .poll(async () => (await readOpenedCitation(electronApp, blockId))?.ok ?? false, {
        timeout: 15000,
      })
      .toBe(true);
    const opened = (await readOpenedCitation(electronApp, blockId))!;
    expect(opened.text).toBe('第一行原文\n第二行原文');
    expect(opened.title).toBe('原文');
    expect(opened.scope).toBe('group');
    expect(opened.version).toBe(1);
    expect(opened.expectedVersion).toBe(1);
    expect(opened.message).toBe('');
  } finally {
    await acpCommand(page, 'close', { sessionId: SESSION }).catch(() => undefined);
    await electronApp.close();
  }
});
