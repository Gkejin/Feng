import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MEMORY_STATE_EVENT,
  parseMemoryCommandPayload,
  parseMemoryStateEvent,
} from '../../packages/contracts/src/index';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities';
import { createMemoryStore, MEMORY_STORE_SERVICE, openStore } from '../../packages/store/src/index';
import { findSecrets, redact } from '../../packages/redact/index.mjs';

const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));
const pluginDir = fileURLToPath(new URL('../../plugins/memory/', import.meta.url));
const { default: applyMemoryPlugin } = await import('../../plugins/memory/server/index.mjs');
const { IGNORED_CONCLUSIONS_FILE } = await import('../../plugins/memory/ignored-conclusions.mjs');

type State = Record<string, unknown>;
interface Suggestion {
  readonly id: string;
  readonly text: string;
}

interface Harness {
  readonly dataDir: string;
  readonly sessionsDir: string;
  readonly states: State[];
  readonly listener: (payload: Record<string, unknown>) => void;
}

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Windows 上 sqlite 句柄释放是异步的；系统临时目录兜底清理。
    }
  }
});

function ignoredFile(h: Harness): string {
  return join(h.dataDir, IGNORED_CONCLUSIONS_FILE);
}

function suggestionsOf(state: State): readonly Suggestion[] {
  const review = state['review'];
  if (review === null || typeof review !== 'object') {
    throw new Error('复查结果不在状态里：' + JSON.stringify(state));
  }
  return (review as { suggestions: readonly Suggestion[] }).suggestions;
}

async function createHarness(): Promise<Harness> {
  const root = mkdtempSync(join(tmpdir(), 'memory-ignore-'));
  tempDirs.push(root);
  const dataDir = join(root, 'data');
  const sessionsDir = join(root, 'sessions');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(sessionsDir, { recursive: true });

  const store = openStore(join(root, 'memory.db'), migrationsDir);
  const memory = createMemoryStore(store, {
    redact,
    findSecrets,
    now: () => Date.now(),
  });
  const values: Record<string, unknown> = {
    'memory.sessionDirectory': sessionsDir,
  };
  const states: State[] = [];
  let listener: ((payload: Record<string, unknown>) => void) | undefined;
  await applyMemoryPlugin(
    {
      [MEMORY_STORE_SERVICE]: memory,
      fs: createPluginCapabilities('memory', { pluginDir, dataDir }).fs,
      'settings:service': { all: () => ({ values }) },
      on: (_type: string, handler: (payload: Record<string, unknown>) => void) => {
        listener = handler;
        return () => undefined;
      },
      effect: (register: () => () => void) => register(),
      emit: (_type: string, payload: { state: State }) => {
        states.push(payload.state);
      },
    },
    { dataDir },
  );
  if (listener === undefined) throw new Error('记忆插件没有接上命令');
  return { dataDir, sessionsDir, states, listener };
}

async function send(h: Harness, payload: Record<string, unknown>): Promise<State> {
  const before = h.states.length;
  h.listener(payload);
  await expect.poll(() => h.states.length, { timeout: 10_000 }).toBeGreaterThan(before);
  return h.states.at(-1)!;
}

function seedRepeatedConclusion(h: Harness, answer = '先查缓存再查数据库'): void {
  const line = JSON.stringify({
    role: 'assistant',
    content: [{ type: 'text', text: answer }],
    timestamp: 1_700_000_000_000,
  });
  for (let index = 0; index < 3; index += 1) {
    writeFileSync(join(h.sessionsDir, `s${index}.jsonl`), line + '\n', 'utf8');
  }
}

describe('记忆复查忽略记录存在插件私有数据里', () => {
  it('契约认得忽略命令和补记用的编号清单', () => {
    expect(
      parseMemoryCommandPayload({ op: 'ignoreRepeatedConclusion', suggestionId: 'rc-1' }),
    ).toMatchObject({ op: 'ignoreRepeatedConclusion', suggestionId: 'rc-1' });
    expect(
      parseMemoryCommandPayload({ op: 'ignoreRepeatedConclusion', suggestionIds: ['rc-1'] }),
    ).toMatchObject({ op: 'ignoreRepeatedConclusion', suggestionIds: ['rc-1'] });
    expect(
      parseMemoryCommandPayload({ op: 'ignoreRepeatedConclusion', suggestionIds: [1] }),
    ).toBeNull();
    expect(
      parseMemoryStateEvent({
        type: MEMORY_STATE_EVENT,
        pluginId: 'memory',
        state: {
          op: 'ignoreRepeatedConclusion',
          blocks: [],
          changes: [],
          ignoredConclusions: ['rc-1'],
        },
      }),
    ).toMatchObject({ state: { ignoredConclusions: ['rc-1'] } });
  });

  it('忽略一条建议后复查不再给出这条', async () => {
    const h = await createHarness();
    seedRepeatedConclusion(h);
    const first = await send(h, { op: 'reviewSessions' });
    const suggestion = suggestionsOf(first)[0]!;
    expect(suggestion.text).toBe('先查缓存再查数据库');

    const ignored = await send(h, {
      op: 'ignoreRepeatedConclusion',
      suggestionId: suggestion.id,
    });
    expect(ignored).toMatchObject({
      op: 'ignoreRepeatedConclusion',
      ignoredConclusions: [suggestion.id],
    });
    expect(JSON.parse(readFileSync(ignoredFile(h), 'utf8'))).toEqual([suggestion.id]);

    const second = await send(h, { op: 'reviewSessions' });
    expect(suggestionsOf(second)).toEqual([]);
  });

  it('忽略文件不是合法 JSON 时按空清单处理，复查和补记都不报错', async () => {
    const h = await createHarness();
    seedRepeatedConclusion(h);
    writeFileSync(ignoredFile(h), '{这不是合法 JSON', 'utf8');

    const review = await send(h, { op: 'reviewSessions' });
    expect(review).toMatchObject({ op: 'reviewSessions' });
    expect(review['code']).toBeUndefined();
    const suggestion = suggestionsOf(review)[0]!;

    const ignored = await send(h, {
      op: 'ignoreRepeatedConclusion',
      suggestionId: suggestion.id,
    });
    expect(ignored['code']).toBeUndefined();
    expect(JSON.parse(readFileSync(ignoredFile(h), 'utf8'))).toEqual([suggestion.id]);
    expect(suggestionsOf(await send(h, { op: 'reviewSessions' }))).toEqual([]);
  });

  it('同一编号忽略两次只记一次，批量补记也去重', async () => {
    const h = await createHarness();
    const first = await send(h, {
      op: 'ignoreRepeatedConclusion',
      suggestionIds: ['rc-a', 'rc-b', 'rc-a'],
    });
    expect(first['ignoredConclusions']).toEqual(['rc-a', 'rc-b']);

    const second = await send(h, {
      op: 'ignoreRepeatedConclusion',
      suggestionId: 'rc-a',
    });
    expect(second['ignoredConclusions']).toEqual(['rc-a', 'rc-b']);
    expect(JSON.parse(readFileSync(ignoredFile(h), 'utf8'))).toEqual(['rc-a', 'rc-b']);
  });
});
