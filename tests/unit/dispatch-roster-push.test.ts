import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';
import { afterEach, describe, expect, it, vi } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-implied-eval -- 单测取主进程源码段验真实行为
const evaluate = new Function('code', 'return Function(code);') as (code: string) => () => unknown;

const mainSource = readFileSync(
  fileURLToPath(new URL('../../apps/shell/main.ts', import.meta.url)),
  'utf8',
);
const begin = '/** BEGIN 名册推送';
const finish = '/** END 名册推送 */';
const from = mainSource.indexOf(begin);
const to = mainSource.indexOf(finish, from);
if (from < 0 || to < 0) throw new Error('main.ts 里找不到名册推送段');
const block = mainSource.slice(from, to + finish.length);
const compiled = transformSync(block, { loader: 'ts', target: 'es2022' }).code;
const factory = evaluate(compiled + '\nreturn createDispatchRosterPush;')() as (deps: {
  send: (payload: Record<string, unknown>) => Promise<unknown>;
  quota: () => { stamp: string; members: Record<string, { limit: number | null }> } | null;
  removed: () => readonly string[];
  now: () => number;
  warn: (error: unknown) => void;
  repushMs: number;
}) => {
  push(): void;
  setLoaded(ids: readonly string[]): void;
  onPluginEvent(event: { type: string; pluginId?: string }): void;
  ready(): boolean;
};

function harness(options: { fail?: boolean } = {}) {
  const sent: Record<string, unknown>[] = [];
  const warned: unknown[] = [];
  let calls = 0;
  const roster = factory({
    send: (payload) => {
      sent.push(payload);
      calls += 1;
      return options.fail && calls === 1
        ? Promise.reject(new Error('PLUGIN_NOT_LOADED'))
        : Promise.resolve([]);
    },
    quota: () => ({ stamp: 'stamp-1', members: { feng: { limit: 3 } } }),
    removed: () => ['gone'],
    now: () => 1000,
    warn: (error) => warned.push(error),
    repushMs: 10_000,
  });
  return { roster, sent, warned };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

afterEach(() => vi.useRealTimers());

describe('启动名册推送', () => {
  it('分工规则没装载时一条命令都不发', () => {
    const { roster, sent } = harness();
    roster.setLoaded(['dispatch', 'worktrees']);
    roster.push();
    expect(roster.ready()).toBe(false);
    expect(sent).toEqual([]);
  });

  it('装载事件到了以后补交一次，带上真实的名册和指纹', async () => {
    const { roster, sent } = harness();
    roster.setLoaded(['dispatch']);
    roster.onPluginEvent({ type: 'plugin/loaded', pluginId: 'dispatch-rules' });
    await settle();
    expect(sent).toEqual([
      { op: 'roster', members: { feng: 3 }, removed: ['gone'], stamp: 'stamp-1' },
    ]);
    roster.push();
    await settle();
    expect(sent).toHaveLength(1);
  });

  it('失败清掉已交标记，同一时刻也能立刻重交，不受节流挡住', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const { roster, sent, warned } = harness({ fail: true });
    roster.setLoaded(['dispatch-rules']);
    await settle();
    expect(sent).toHaveLength(1);
    expect(warned).toHaveLength(1);
    roster.push();
    await settle();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
  });
});
