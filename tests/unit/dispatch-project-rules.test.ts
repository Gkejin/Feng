import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * G9 走查 52：派活时按项目分类附规矩。项目工作台登记过的仓库，卡首先说清是开源还是私人项目，
 * 再附那一类的规矩；没登记、项目插件没开、查出错都照原样发。
 */
const rulesCardUrl = new URL('../../plugins/dispatch/server/rules-card.mjs', import.meta.url).href;
const { cardWithRules, projectRulesLines } = (await import(rulesCardUrl)) as {
  cardWithRules: (memberId: string, card: string, task: Record<string, unknown>) => Promise<string>;
  projectRulesLines: (rules: unknown) => string[];
};
const projectsRulesUrl = new URL('../../plugins/projects/server/rules.mjs', import.meta.url).href;
const { OPEN_SOURCE_FIRST_LINE, PRIVATE_FIRST_LINE } = (await import(projectsRulesUrl)) as {
  OPEN_SOURCE_FIRST_LINE: readonly string[];
  PRIVATE_FIRST_LINE: readonly string[];
};
const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const OPEN_RULES = {
  projectId: 'p-1',
  name: '示例组件库',
  visibility: 'open-source',
  firstLine: [...OPEN_SOURCE_FIRST_LINE],
};
const PRIVATE_RULES = {
  projectId: 'p-2',
  name: '私人笔记',
  visibility: 'private',
  firstLine: [...PRIVATE_FIRST_LINE],
};

describe('卡首的项目规矩', () => {
  it('开源项目带公开仓库红线，私人项目只提醒照 AGENTS.md 办', async () => {
    const open = await cardWithRules('feng', '把按钮改大', {
      writeScope: ['src/a.ts'],
      projectRules: OPEN_RULES,
    });
    expect(open.split('\n')[0]).toBe('这件活在登记的开源项目「示例组件库」里：');
    for (const line of OPEN_SOURCE_FIRST_LINE) expect(open).toContain(line);
    expect(open).not.toContain(PRIVATE_FIRST_LINE[0]);
    expect(open.endsWith('把按钮改大')).toBe(true);

    const mine = await cardWithRules('feng', '把按钮改大', {
      writeScope: ['src/a.ts'],
      projectRules: PRIVATE_RULES,
    });
    expect(mine.split('\n')[0]).toBe('这件活在登记的私人项目「私人笔记」里：');
    expect(mine).toContain(PRIVATE_FIRST_LINE[0]);
    expect(mine).not.toContain(OPEN_SOURCE_FIRST_LINE[0]);
  });

  it('没登记或规矩不成形：卡首不加，和原来一字不差', async () => {
    const plain = await cardWithRules('feng', '把按钮改大', { writeScope: ['src/a.ts'] });
    for (const rules of [null, undefined, {}, { firstLine: [] }, { firstLine: 'x' }, []]) {
      expect(projectRulesLines(rules)).toEqual([]);
      expect(
        await cardWithRules('feng', '把按钮改大', {
          writeScope: ['src/a.ts'],
          projectRules: rules,
        }),
      ).toBe(plain);
    }
  });
});

const COMMAND_EVENT = 'dispatch/command';
const ACP_COMMAND_EVENT = 'acp/command';
const WORKTREE_PATH = fileURLToPath(new URL('../../plugins', import.meta.url));
const REPO_PATH = fileURLToPath(new URL('../../', import.meta.url));

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function makeHarness(registry: unknown) {
  const listeners = new Map<string, Listener[]>();
  const prompts: Record<string, unknown>[] = [];
  const asked: string[] = [];
  const row = { id: 'wt-1', taskId: 'task-1', worktreePath: WORKTREE_PATH, repoPath: REPO_PATH };
  const ctx: Record<string, unknown> = {
    emit(event: string, payload: Record<string, unknown>): void {
      if (event === ACP_COMMAND_EVENT && isRecord(payload) && payload['op'] === 'prompt') {
        prompts.push(payload);
      }
      for (const handler of [...(listeners.get(event) ?? [])]) void handler(payload);
    },
    on(event: string, handler: Listener) {
      listeners.set(event, [...(listeners.get(event) ?? []), handler]);
      return () => undefined;
    },
    effect(run: () => (() => void) | void) {
      run();
      return () => undefined;
    },
    'settings:service': { all: () => ({ values: {} as Record<string, unknown> }) },
    'worktrees:store': {
      list: () => [row],
      getById: (id: string) => (id === 'wt-1' ? row : null),
      getByTask: () => null,
    },
    ...(registry === undefined
      ? {}
      : {
          'projects:registry': isRecord(registry)
            ? {
                ...registry,
                rulesForPath(path: string) {
                  asked.push(path);
                  return (registry['rulesForPath'] as (path: string) => unknown)(path);
                },
              }
            : registry,
        }),
  };
  await applyDispatch(ctx, {
    dataDir: '/data/dispatch',
    pluginDir: '/plugins/dispatch',
    timer: { setInterval: () => ({ dispose: () => undefined }) },
  });
  return {
    prompts,
    asked,
    async dispatch(taskId: string, sessionId: string): Promise<void> {
      for (const handler of [...(listeners.get(COMMAND_EVENT) ?? [])]) {
        await handler({
          op: 'dispatch',
          taskId,
          sessionId,
          memberId: 'fake-member',
          title: '整理周报',
          text: '把本周做完的列出来',
          worktree: 'wt-1',
        });
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    },
  };
}

describe('派活时按项目查规矩', () => {
  it('在工作副本里做的，按副本出自的仓库查；查到开源项目卡首就带红线', async () => {
    const harness = await makeHarness({ rulesForPath: () => Promise.resolve(OPEN_RULES) });
    await harness.dispatch('task-1', 'session-1');
    expect(harness.asked).toEqual([REPO_PATH]);
    expect(harness.prompts).toHaveLength(1);
    const text = String(harness.prompts[0]?.['text']);
    expect(text).toContain('这件活在登记的开源项目「示例组件库」里：');
    expect(text).toContain(OPEN_SOURCE_FIRST_LINE[0]);
    expect(text).toContain('把本周做完的列出来');
  });

  it('项目插件没开、没登记、查出错：照原样派，不加项目规矩', async () => {
    for (const registry of [
      undefined,
      { rulesForPath: () => Promise.resolve(null) },
      { rulesForPath: () => Promise.reject(new Error('读不了清单')) },
    ]) {
      const harness = await makeHarness(registry);
      await harness.dispatch('task-1', 'session-1');
      expect(harness.prompts).toHaveLength(1);
      const text = String(harness.prompts[0]?.['text']);
      expect(text).not.toContain('这件活在登记的');
      expect(text).toContain('把本周做完的列出来');
    }
  });
});
