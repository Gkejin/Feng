import { afterEach, describe, expect, it } from 'vitest';
import { startGroupsHarness, type HarnessWorkspace } from './helpers/groups-harness';

type SettingsRead =
  | { readonly phase: 'loading' }
  | { readonly phase: 'ready'; readonly values: Readonly<Record<string, unknown>> }
  | { readonly phase: 'error'; readonly message: string };
interface Goal {
  readonly objective: string;
  readonly maxRounds: number;
  readonly rounds: number;
  readonly status: string;
}
interface Progress {
  readonly text: string;
  readonly status: string;
  readonly attention: boolean;
}

// 根 tsconfig 不给插件源码映射 react：用算出来的路径运行期载入（同 chat-addressee.test.ts）。
const scopeUrl = '../../plugins/chat/client/ui/composer-scope';
const autoUrl = '../../plugins/chat/client/ui/auto-sent';
const slashUrl = '../../plugins/chat/client/ui/SlashPicker';
const skillsUrl = '../../plugins/chat/client/ui/skills';
const scope = (await import(scopeUrl)) as {
  CHAT_MODES: readonly string[];
  CHAT_MODE_LABELS: Readonly<Record<string, string>>;
  chooseMode: (
    service: Pick<HarnessWorkspace, 'setMode'>,
    sessionId: string,
    mode: string,
    goal?: { objective: string; maxRounds: number },
  ) => Promise<void>;
  goalProgress: (mode: string, goal: Goal | null) => Progress | null;
  defaultMaxRounds: (settings: SettingsRead) => number;
  parseMaxRounds: (raw: string, fallback: number) => number;
  scopeOf: (sessionId: string, session: unknown, pending: unknown) => { mode: string };
};
const { autoSentBy, AUTO_SENT_LABELS } = (await import(autoUrl)) as {
  autoSentBy: (detail: Record<string, unknown>) => string | null;
  AUTO_SENT_LABELS: Readonly<Record<string, string>>;
};
const { filterModes, skillsEmptyText } = (await import(slashUrl)) as {
  filterModes: (keyword: string) => readonly string[];
  skillsEmptyText: (read: unknown, keyword: string) => string;
};
const skills = (await import(skillsUrl)) as {
  fetchSkills: (bridge: unknown) => Promise<readonly { name: string; path: string }[]>;
  skillInsert: (skill: { name: string; path: string; description: string }) => {
    text: string;
    file: { name: string; path: string };
  };
};

let stop: (() => void) | undefined;
afterEach(() => {
  stop?.();
  stop = undefined;
});

describe('输入框模式（走查 97）', () => {
  it('三种模式，名字只用契约那一份', () => {
    expect(scope.CHAT_MODES).toEqual(['normal', 'plan', 'goal']);
    expect(scope.CHAT_MODES.map((mode) => scope.CHAT_MODE_LABELS[mode])).toEqual([
      '普通',
      '计划',
      '目标',
    ]);
  });

  it('切到普通、计划：只交模式；切到目标：带目标正文和最多几轮（真的群插件服务）', async () => {
    const harness = await startGroupsHarness([
      { id: 's-a', groupId: 'g-a', title: '原对话', updatedAt: 10 },
    ]);
    stop = harness.stop;
    const ws = harness.workspace();
    await scope.chooseMode(ws, 's-a', 'plan');
    await scope.chooseMode(ws, 's-a', 'goal', { objective: '  把测试修绿  ', maxRounds: 12 });
    await scope.chooseMode(ws, 's-a', 'goal', { objective: '', maxRounds: 5 });
    const ops = harness.sent.filter((payload) => payload['op'] === 'setSessionMode');
    expect(ops).toEqual([
      { op: 'setSessionMode', sessionId: 's-a', mode: 'plan' },
      {
        op: 'setSessionMode',
        sessionId: 's-a',
        mode: 'goal',
        objective: '把测试修绿',
        maxRounds: 12,
      },
      // 目标空着：不带 objective，后端拿发的第一句当目标。
      { op: 'setSessionMode', sessionId: 's-a', mode: 'goal', maxRounds: 5 },
    ]);
  });

  it('新对话：模式、目标和轮数记在 pendingScope，发第一句时建会话后交过去', async () => {
    const harness = await startGroupsHarness([]);
    stop = harness.stop;
    const ws = harness.workspace();
    await scope.chooseMode(ws, '', 'goal', { objective: '写完第一章', maxRounds: 8 });
    const pending = ws.store.getState().pendingScope;
    expect(pending).toMatchObject({ mode: 'goal', objective: '写完第一章', maxRounds: 8 });
    expect(scope.scopeOf('', undefined, pending).mode).toBe('goal');
    expect(harness.sent.some((payload) => payload['op'] === 'setSessionMode')).toBe(false);
    await ws.send('开始');
    const created = harness.sent.find((payload) => payload['op'] === 'newSession');
    expect(harness.sent).toContainEqual({
      op: 'setSessionMode',
      sessionId: created?.['id'],
      mode: 'goal',
      objective: '写完第一章',
      maxRounds: 8,
    });
  });

  it('最多几轮：默认读设置 chat.goalMaxRounds，没读到按 20；填的收进 1 到 100', () => {
    expect(scope.defaultMaxRounds({ phase: 'ready', values: { 'chat.goalMaxRounds': 7 } })).toBe(7);
    expect(scope.defaultMaxRounds({ phase: 'loading' })).toBe(20);
    expect(scope.parseMaxRounds('', 9)).toBe(9);
    expect(scope.parseMaxRounds('abc', 9)).toBe(9);
    expect(scope.parseMaxRounds('0', 9)).toBe(1);
    expect(scope.parseMaxRounds('500', 9)).toBe(100);
    expect(scope.parseMaxRounds(' 12 ', 9)).toBe(12);
  });
});

describe('目标进度文字', () => {
  const goal = (more: Partial<Goal>): Goal => ({
    objective: '修绿',
    maxRounds: 20,
    rounds: 3,
    status: 'running',
    ...more,
  });

  it('第几轮 / 最多几轮 · 状态，五种状态各一句', () => {
    expect(scope.goalProgress('goal', goal({}))?.text).toBe('目标第 3 / 20 轮 · 在跑');
    expect(scope.goalProgress('goal', goal({ status: 'achieved' }))?.text).toBe(
      '目标第 3 / 20 轮 · 已达成',
    );
    expect(scope.goalProgress('goal', goal({ status: 'exhausted', rounds: 20 }))).toMatchObject({
      text: '目标第 20 / 20 轮 · 用完轮数',
      attention: true,
    });
    expect(scope.goalProgress('goal', goal({ status: 'blocked' }))).toMatchObject({
      text: '目标第 3 / 20 轮 · 要你决定',
      attention: true,
    });
    expect(scope.goalProgress('goal', goal({ status: 'stopped' }))?.text).toBe(
      '目标第 3 / 20 轮 · 已停',
    );
  });

  it('不是目标模式、还没定目标（等第一句当目标）、状态认不出：不出这一行', () => {
    expect(scope.goalProgress('normal', goal({}))).toBeNull();
    expect(scope.goalProgress('goal', null)).toBeNull();
    expect(
      scope.goalProgress('goal', goal({ objective: '', rounds: 0, status: 'stopped' })),
    ).toBeNull();
    expect(scope.goalProgress('goal', goal({ status: '乱写' }))).toBeNull();
  });
});

describe('模式替你发的话、斜杠菜单的模式和技能（走查 96、97）', () => {
  it('detail.auto 标了 goal、plan 的才算模式发的，各有一个名字', () => {
    expect(autoSentBy({ auto: 'goal' })).toBe('goal');
    expect(autoSentBy({ auto: 'plan' })).toBe('plan');
    expect(autoSentBy({})).toBeNull();
    expect(autoSentBy({ auto: 'user' })).toBeNull();
    expect(AUTO_SENT_LABELS['goal']).toBe('目标模式自动接着发');
    expect(AUTO_SENT_LABELS['plan']).toBe('计划模式替你回');
  });

  it('斜杠「模式」一类按名字、说明、英文名筛', () => {
    expect(filterModes('')).toEqual(['normal', 'plan', 'goal']);
    expect(filterModes('目标')).toEqual(['goal']);
    expect(filterModes('PLAN')).toEqual(['plan']);
    expect(filterModes('没有这个')).toEqual([]);
  });

  it('技能一类：读着不说没有，没读到写原因', () => {
    expect(skillsEmptyText({ phase: 'loading' }, '')).toBe('正在读技能…');
    expect(skillsEmptyText({ phase: 'error', message: '记忆插件没回话' }, '')).toBe(
      '没读到技能：记忆插件没回话',
    );
    expect(skillsEmptyText({ phase: 'ready', skills: [] }, '')).toContain('还没有技能');
    expect(skillsEmptyText({ phase: 'ready', skills: [{ name: 'a' }] }, 'x')).toBe(
      '没有带「x」的技能',
    );
  });

  it('技能清单按 requestId 认记忆插件的回话；没设记忆文件夹算没有；挑中写上并挂说明', async () => {
    let listener: (event: Record<string, unknown>) => void = () => undefined;
    const asked: Record<string, unknown>[] = [];
    const bridge = (reply: (requestId: string) => Record<string, unknown>) => ({
      command: (payload: Record<string, unknown>) => {
        asked.push(payload);
        // 别的请求的回话先到，不能认错。
        // 回话照记忆插件真的样子：op、blocks、changes 都带上（parseMemoryStateEvent 要它们）。
        const base = { op: 'listSkills', blocks: [], changes: [] };
        listener({
          type: 'memory/state',
          pluginId: 'memory',
          state: { ...base, requestId: 'other' },
        });
        listener({
          type: 'memory/state',
          pluginId: 'memory',
          state: { ...base, ...reply(String(payload['requestId'])) },
        });
        return Promise.resolve(undefined);
      },
      subscribe: (next: (event: Record<string, unknown>) => void) => {
        listener = next;
        return () => undefined;
      },
      // 回话是同步推的，到不了超时；超时那条路由 SKILLS_TIMEOUT_MS 管。
      setTimer: () => () => undefined,
    });
    const listed = await skills.fetchSkills(
      bridge((requestId) => ({
        requestId,
        skills: [
          { name: '写周报', path: 'D:\\我的\\技能\\写周报\\SKILL.md', description: '每周五用' },
          { name: '', path: 'x', description: '' },
        ],
      })),
    );
    expect(asked[0]?.['op']).toBe('listSkills');
    expect(listed.map((item) => item.name)).toEqual(['写周报']);
    await expect(
      skills.fetchSkills(
        bridge((requestId) => ({ requestId, code: 'memory-rules-path-missing', error: '还没设' })),
      ),
    ).resolves.toEqual([]);
    await expect(
      skills.fetchSkills(bridge((requestId) => ({ requestId, error: '读不了' }))),
    ).rejects.toThrow('读不了');
    // 记忆插件没装、没回话：到点按没读到。
    await expect(
      skills.fetchSkills({
        command: () => Promise.resolve(undefined),
        subscribe: () => () => undefined,
        setTimer: (run: () => void) => {
          queueMicrotask(run);
          return () => undefined;
        },
      }),
    ).rejects.toThrow('记忆插件没回话');
    const insert = skills.skillInsert({
      name: '写周报',
      path: 'D:\\我的\\技能\\写周报\\SKILL.md',
      description: '',
    });
    expect(insert.text).toBe('用技能「写周报」：');
    expect(insert.file.path).toBe('D:\\我的\\技能\\写周报\\SKILL.md');
  });
});
