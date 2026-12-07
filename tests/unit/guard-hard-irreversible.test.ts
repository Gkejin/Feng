import { describe, expect, it } from 'vitest';

const guardUrl = new URL('../../plugins/guard/server/index.mjs', import.meta.url).href;
const guardServer = (await import(guardUrl)) as unknown as {
  default: (ctx: unknown) => Promise<void>;
};
const { default: applyGuard } = guardServer;
const { isAutoApprovable } = await import('../../plugins/approvals/state.mjs');

type Card = Record<string, unknown>;

function fakeCtx() {
  const handlers: { event: string; handler: (payload: unknown) => void }[] = [];
  const emitted: { event: string; payload: Record<string, unknown> }[] = [];
  return {
    handlers,
    emitted,
    on(event: string, handler: (payload: unknown) => void) {
      handlers.push({ event, handler });
      return () => undefined;
    },
    emit(event: string, payload: Record<string, unknown>) {
      emitted.push({ event, payload });
    },
    effect(fn: () => () => void) {
      fn();
    },
  };
}

function memberUpdate(command: string, paths: string[]) {
  return {
    kind: 'tool_call',
    memberId: 'fake-member',
    sessionId: 'fake-session',
    text: JSON.stringify({
      command,
      paths,
      taskId: 'guard-hard-irreversible',
      workCopy: 'C:\\work\\copy',
      allowedPaths: ['C:\\work\\copy'],
    }),
  };
}

describe('闸门三类硬操作一律不可撤且说明分开写', () => {
  it('删除、推送、改配置都出不可撤审批卡，三类说明各不相同，不会被自动放行', async () => {
    const ctx = fakeCtx();
    await applyGuard(ctx);

    const fire = ctx.handlers.find((entry) => entry.event === 'member/update')?.handler;
    if (!fire) throw new Error('闸门没注册 member/update');

    fire(memberUpdate('del C:\\work\\copy\\draft.txt', ['C:\\work\\copy\\draft.txt']));
    fire(memberUpdate('git push origin main', []));
    fire(
      memberUpdate('npm config set registry https://example.invalid', [
        'C:\\Users\\tester\\AppData\\Roaming\\npmrc',
      ]),
    );

    const cards: Card[] = ctx.emitted
      .filter((entry) => entry.event === 'approvals/command' && entry.payload['op'] === 'enqueue')
      .map((entry) => entry.payload['card'] as Card);
    expect(cards.map((card) => card['category'])).toEqual(['delete', 'push', 'config']);
    for (const card of cards) {
      expect(card['reversible']).toBe(false);
    }

    const [deleteCard, pushCard, configCard] = cards;
    if (!deleteCard || !pushCard || !configCard) throw new Error('三类审批卡没出齐');
    const whys = [deleteCard, pushCard, configCard].map((card) => String(card['why']));
    const ifNots = [deleteCard, pushCard, configCard].map((card) => String(card['ifNot']));
    expect(new Set(whys).size).toBe(3);
    expect(new Set(ifNots).size).toBe(3);
    expect(whys.every((text) => text !== '')).toBe(true);
    expect(ifNots.every((text) => text !== '')).toBe(true);
    expect(String(pushCard['ifNot'])).toContain('推上去别人就能看到，撤不回来');
    expect(String(configCard['ifNot'])).toContain('改了配置撤不回来，要自己改回去');

    expect(isAutoApprovable({ readOnly: true, reversible: false, clearScope: true })).toBe(false);
    for (const card of cards) {
      expect(
        isAutoApprovable({
          readOnly: true,
          reversible: card['reversible'],
          clearScope: true,
        }),
      ).toBe(false);
    }
  });
});
