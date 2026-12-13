import { describe, expect, it, vi } from 'vitest';

const {
  createRunState,
  projectUpdate,
  groupedBars,
  editResend,
  recordStep,
  setDeterminacy,
  clearDeterminacy,
  rerunStep,
  UPDATE_KINDS,
  BAR_LIMIT,
} = await import('../../plugins/render-run/state.mjs');

describe('render-run 执行条数据整理', () => {
  it('七类事件各整理出对应数据', () => {
    const state = createRunState();
    for (const kind of UPDATE_KINDS) {
      projectUpdate(state, { kind, text: `正文-${kind}`, raw: `原始-${kind}` });
    }
    const groups = groupedBars(state);
    expect(state.bars).toHaveLength(7);
    for (const kind of UPDATE_KINDS) {
      const bars = groups[kind];
      expect(bars).toHaveLength(1);
      expect(bars[0]?.kind).toBe(kind);
      expect(bars[0]?.title).toBeTruthy();
      expect(bars[0]?.body).toBe(`正文-${kind}`);
      expect(bars[0]?.raw).toBe(`原始-${kind}`);
      expect(bars[0]?.collapsed).toBe(true);
    }
  });

  it('未知 kind 归到 config，不会丢数据', () => {
    const state = createRunState();
    const bar = projectUpdate(state, { kind: '不认识', text: '兜底' });
    expect(bar.kind).toBe('config');
    expect(bar.body).toBe('兜底');
  });

  it('同成员同轮同工具调用的重发并成一条，乱序帧按轮次排', () => {
    const state = createRunState();
    const second = projectUpdate(state, {
      kind: 'message',
      memberId: 'member-1',
      round: 2,
      text: '第2轮',
    });
    projectUpdate(state, { kind: 'message', memberId: 'member-1', round: 1, text: '第1轮' });
    const first = projectUpdate(state, {
      kind: 'message',
      memberId: 'member-1',
      round: 1,
      text: '第1轮重发',
      raw: '重发原文',
    });
    expect(state.bars).toHaveLength(2);
    expect(state.bars.map((bar) => bar.body)).toEqual(['第1轮重发', '第2轮']);
    expect(state.bars.map((bar) => bar.round)).toEqual([1, 2]);
    expect(first).toBe(state.bars[0]);
    expect(second).toBe(state.bars[1]);
    expect(state.bars[0]?.raw).toBe('重发原文');
  });

  it('条数超过上限只留最新的，最旧的收起并留说明', () => {
    const state = createRunState();
    const total = BAR_LIMIT + 5;
    for (let i = 0; i < total; i += 1) {
      projectUpdate(state, { kind: 'message', text: `消息${i}`, round: i });
    }
    expect(state.bars).toHaveLength(BAR_LIMIT + 1);
    const notice = state.bars[0];
    expect(notice?.kind).toBe('notice');
    expect(notice?.collapsedCount).toBe(5);
    expect(notice?.body).toContain('更早的 5 条已收起');
    // 留的是最新的那批；被丢掉的消息0~4 不再出现。
    expect(state.bars[1]?.body).toBe('消息5');
    expect(state.bars[state.bars.length - 1]?.body).toBe(`消息${total - 1}`);
    expect(state.bars.some((bar) => bar.body === '消息0')).toBe(false);
  });

  it('单条正文超长截断并标出，界面折叠要的头尾都留着', () => {
    const state = createRunState();
    const lines = Array.from({ length: 2100 }, (_, i) => `第${i}行`);
    const long = lines.join('\n');
    const bar = projectUpdate(state, { kind: 'message', text: long, round: 0 });
    expect(bar.truncated).toBe(true);
    expect(bar.body).not.toBe(long);
    expect(bar.body).toContain('已收起');
    expect(bar.body).toContain('第0行'); // 折叠态头 8 行
    expect(bar.body).toContain('第2099行'); // 展开态尾 2000 行
    expect(String(bar.body).split('\n').length).toBeLessThan(lines.length);
    expect(bar.raw).not.toBe(long);
  });
});

describe('render-run 编辑重发', () => {
  it('编辑重发记录原文与改文', () => {
    const state = createRunState();
    const step = recordStep(state, { id: 's1', status: 'error', params: { text: '旧' } });
    const updated = editResend(state, 's1', '新');
    expect(updated?.resends).toEqual([{ from: '旧', to: '新' }]);
    expect(updated?.params['text']).toBe('新');
    expect(step.status).toBe('pending');
  });
});

describe('render-run 三档确定性标记', () => {
  it('一开始没有标记：成员一轮做完才给档位', () => {
    expect(createRunState().determinacy).toBe('');
  });

  it('等批准、等回答、停下了把标记清掉，不说成拿不准', () => {
    const state = createRunState();
    setDeterminacy(state, 'certain', '做完了');
    expect(clearDeterminacy(state)).toEqual({ determinacy: '', summary: '' });
    expect(state.determinacy).toBe('');
    expect(state.summary).toBe('');
  });

  it('三档都能出现，拿不准只说事实不问确认', () => {
    const state = createRunState();
    expect(setDeterminacy(state, 'certain', '已完成')).toEqual({
      determinacy: 'certain',
      summary: '已完成',
    });
    expect(setDeterminacy(state, 'likely', '应该没问题')).toEqual({
      determinacy: 'likely',
      summary: '应该没问题',
    });
    const uncertain = setDeterminacy(state, 'uncertain', '改了配置，需要你确认');
    expect(uncertain).toEqual({ determinacy: 'uncertain', summary: '改了配置' });
    const blank = setDeterminacy(state, 'uncertain', '');
    expect(blank.summary).toBe('这一步的结果没核实');
    expect(blank.summary).not.toContain('需要你确认');
  });

  it('未知档位降级为 uncertain，摘要只说没核实', () => {
    const state = createRunState();
    const result = setDeterminacy(state, '不知道', '结果未知');
    expect(result.determinacy).toBe('uncertain');
    expect(result.summary).toBe('结果未知');
    expect(result.summary).not.toContain('需要你确认');
  });
});

describe('render-run 按步重跑', () => {
  it('失败步改参数重跑时假成员只多一次该步调用', () => {
    const state = createRunState();
    recordStep(state, { id: 's1', status: 'ok', params: { path: 'a' } });
    recordStep(state, { id: 's2', status: 'error', params: { path: 'b' } });
    recordStep(state, { id: 's3', status: 'ok', params: { path: 'c' } });
    const executor = vi.fn();
    const calls = rerunStep(state, 's2', { path: 'b-fixed' }, executor);
    expect(calls).toBe(1);
    expect(executor).toHaveBeenCalledTimes(1);
    expect(executor).toHaveBeenCalledWith({ stepId: 's2', params: { path: 'b-fixed' } });
    expect(state.steps.map((step) => step.runs)).toEqual([0, 1, 0]);
    expect(state.steps.map((step) => step.status)).toEqual(['ok', 'ok', 'ok']);
    expect(state.steps[1]?.params['path']).toBe('b-fixed');
    expect(state.steps[0]?.params['path']).toBe('a');
    expect(state.steps[2]?.params['path']).toBe('c');
  });

  it('找不到步骤时不调用 executor', () => {
    const state = createRunState();
    const executor = vi.fn();
    expect(rerunStep(state, '不存在', {}, executor)).toBe(0);
    expect(executor).not.toHaveBeenCalled();
  });
});

type Dict = Record<string, unknown>;
type Listener = (payload: Dict) => void | Promise<void>;

interface HarnessEvent {
  readonly event: string;
  readonly payload: Dict;
}

const RENDER_RUN_COMMAND = 'render-run/command';
const RENDER_RUN_STATE = 'render-run/state';
const DISPATCH_COMMAND = 'dispatch/command';
const DISPATCH_STATE = 'dispatch/state';
const GROUPS_COMMAND = 'groups/command';
const GROUPS_STATE = 'groups/state';

const renderRunUrl = new URL('../../plugins/render-run/server/index.mjs', import.meta.url).href;
const { default: applyRenderRun } = (await import(renderRunUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

interface RestoreHarness {
  readonly events: HarnessEvent[];
  /** 发一条命令，不等它跑完：还原要等两路回帧，测试得先把回帧发回来。 */
  start(payload: Dict): Promise<unknown>;
  emit(event: string, payload: Dict): Promise<void>;
  /** 手动定时器下触发等回帧的超时分支。 */
  fireTimers(): void;
}

async function tick(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

async function makeRestoreHarness(
  options: { manualTimers?: boolean } = {},
): Promise<RestoreHarness> {
  const listeners = new Map<string, Listener[]>();
  const events: HarnessEvent[] = [];
  const pendingTimers: (() => void)[] = [];
  const emit = (event: string, payload: Dict): void => {
    events.push({ event, payload });
    for (const handler of [...(listeners.get(event) ?? [])]) {
      void handler(payload);
    }
  };
  const ctx: Record<string, unknown> = {
    emit: (event: string, payload: Dict): void => emit(event, payload),
    on(event: string, handler: Listener) {
      const current = [...(listeners.get(event) ?? []), handler];
      listeners.set(event, current);
      return () => {
        listeners.set(
          event,
          current.filter((item) => item !== handler),
        );
      };
    },
    effect(run: () => (() => void) | void) {
      run();
      return () => undefined;
    },
    reflect: { get: () => undefined },
  };
  await applyRenderRun(ctx, {
    timer: {
      setTimeout(callback: () => void, ms: number) {
        if (options.manualTimers === true) {
          pendingTimers.push(callback);
          return { dispose: () => undefined };
        }
        const id = setTimeout(callback, ms);
        return { dispose: () => clearTimeout(id) };
      },
    },
  });
  return {
    events,
    start(payload) {
      const handlers = [...(listeners.get(RENDER_RUN_COMMAND) ?? [])];
      events.push({ event: RENDER_RUN_COMMAND, payload });
      return Promise.all(handlers.map((handler) => Promise.resolve(handler(payload))));
    },
    async emit(event, payload) {
      emit(event, payload);
      await tick();
    },
    fireTimers() {
      for (const callback of [...pendingTimers]) callback();
      pendingTimers.length = 0;
    },
  };
}

/** 命令监听发出去的那几条。 */
function opsOf(events: HarnessEvent[], event: string, op: string): Dict[] {
  return events
    .filter((item) => item.event === event && item.payload['op'] === op)
    .map((item) => item.payload);
}

/** 最近一帧执行条状态：还原记在哪、restoring 报成什么样，都从这儿看。 */
function lastState(events: HarnessEvent[]): Dict {
  const found = [...events].reverse().find((item) => item.event === RENDER_RUN_STATE);
  const state = found === undefined ? undefined : found.payload['state'];
  return typeof state === 'object' && state !== null ? (state as Dict) : {};
}

function acpRestores(events: HarnessEvent[]): Dict[] {
  return opsOf(events, 'acp/command', 'restore');
}

function restoreOf(overrides: Dict): Dict {
  return {
    op: 'restore',
    sessionId: 'sess-1',
    memberId: 'member-1',
    messageId: 'msg-1',
    at: 500,
    ...overrides,
  };
}

describe('render-run 还原按方式分两路', () => {
  it('只还原文件：只发派活 restoreWorktree，不发收对话、也不给驱动发 restore', async () => {
    const harness = await makeRestoreHarness();

    const running = harness.start(restoreOf({ mode: 'code' }));
    await tick();

    const sent = opsOf(harness.events, DISPATCH_COMMAND, 'restoreWorktree');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      sessionId: 'sess-1~member-1',
      memberId: 'member-1',
      messageId: 'msg-1',
      at: 500,
    });
    expect(typeof sent[0]?.['requestId']).toBe('string');
    expect(opsOf(harness.events, GROUPS_COMMAND, 'rewindSession')).toHaveLength(0);
    expect(acpRestores(harness.events)).toHaveLength(0);
    expect(lastState(harness.events)['restoring']).toMatchObject({
      messageId: 'msg-1',
      mode: 'code',
    });

    await harness.emit(DISPATCH_STATE, {
      state: {
        restore: {
          requestId: sent[0]?.['requestId'],
          ok: true,
          reason: '',
          label: '第 1 轮开始前',
        },
      },
    });
    await running;

    const state = lastState(harness.events);
    expect(state['restoring']).toBeNull();
    expect(state['restores']).toEqual([
      {
        id: '1',
        mode: 'code',
        at: 500,
        messageId: 'msg-1',
        files: { ok: true, reason: '', label: '第 1 轮开始前' },
        rewoundCount: 0,
      },
    ]);
  });

  it('只还原对话：只发帮手小组 rewindSession，收起条数照记，一条 worktree 命令都不发', async () => {
    const harness = await makeRestoreHarness();

    const running = harness.start(restoreOf({ mode: 'conversation' }));
    await tick();

    expect(opsOf(harness.events, DISPATCH_COMMAND, 'restoreWorktree')).toHaveLength(0);
    const rewind = opsOf(harness.events, GROUPS_COMMAND, 'rewindSession');
    expect(rewind).toHaveLength(1);
    expect(rewind[0]).toMatchObject({ sessionId: 'sess-1', messageId: 'msg-1' });
    expect(acpRestores(harness.events)).toHaveLength(0);

    await harness.emit(GROUPS_STATE, {
      state: { id: 'sess-1', rewind: { ok: true, rewoundCount: 3, rewindPending: ['member-1'] } },
    });
    await running;

    const restores = lastState(harness.events)['restores'] as Dict[];
    expect(restores).toHaveLength(1);
    expect(restores[0]).toMatchObject({
      mode: 'conversation',
      at: 500,
      files: { ok: true, reason: '', label: '' },
      rewoundCount: 3,
    });
  });

  it('都还原：对话先收起再退文件，文件退不成也照样记收起条数', async () => {
    const harness = await makeRestoreHarness();

    const running = harness.start(restoreOf({ mode: 'both', at: 700 }));
    await tick();

    expect(opsOf(harness.events, GROUPS_COMMAND, 'rewindSession')).toHaveLength(1);
    expect(opsOf(harness.events, DISPATCH_COMMAND, 'restoreWorktree')).toHaveLength(0);
    expect(lastState(harness.events)['restoring']).toMatchObject({ mode: 'both' });

    await harness.emit(GROUPS_STATE, {
      state: { id: 'sess-1', rewind: { ok: true, rewoundCount: 2, rewindPending: [] } },
    });
    await tick();

    const sent = opsOf(harness.events, DISPATCH_COMMAND, 'restoreWorktree');
    expect(sent).toHaveLength(1);
    await harness.emit(DISPATCH_STATE, {
      state: {
        restore: {
          requestId: sent[0]?.['requestId'],
          ok: false,
          reason: '没能退回文件：预览没回话，文件没动',
          label: '',
        },
      },
    });
    await running;

    const restores = lastState(harness.events)['restores'] as Dict[];
    expect(restores).toHaveLength(1);
    const files = restores[0]?.['files'] as Dict;
    expect(files['ok']).toBe(false);
    expect(String(files['reason'])).toContain('没能退回文件');
    expect(restores[0]?.['rewoundCount']).toBe(2);
    expect(restores[0]?.['mode']).toBe('both');
    expect(acpRestores(harness.events)).toHaveLength(0);
  });
});

function restoreOptionsOf(overrides: Dict): Dict {
  return {
    op: 'restoreOptions',
    sessionId: 'sess-1',
    memberId: 'member-1',
    messageId: 'msg-1',
    at: 500,
    ...overrides,
  };
}

describe('render-run 开菜单先查能不能退文件', () => {
  it('发派活 findRestorePoint：带成员会话键、成员编号、这句的编号和发来的时间', async () => {
    const harness = await makeRestoreHarness({ manualTimers: true });

    const running = harness.start(restoreOptionsOf({}));
    await tick();

    const sent = opsOf(harness.events, DISPATCH_COMMAND, 'findRestorePoint');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      sessionId: 'sess-1~member-1',
      memberId: 'member-1',
      messageId: 'msg-1',
      at: 500,
    });
    expect(typeof sent[0]?.['requestId']).toBe('string');
    expect(opsOf(harness.events, GROUPS_COMMAND, 'rewindSession')).toHaveLength(0);
    expect(acpRestores(harness.events)).toHaveLength(0);

    harness.fireTimers();
    await running;
  });

  it('派活回帧写进 restoreOptions[messageId]，按 requestId 对上', async () => {
    const harness = await makeRestoreHarness();

    const running = harness.start(restoreOptionsOf({ messageId: 'msg-2' }));
    await tick();
    const sent = opsOf(harness.events, DISPATCH_COMMAND, 'findRestorePoint');
    expect(sent).toHaveLength(1);

    await harness.emit(DISPATCH_STATE, {
      state: {
        restorePoint: {
          requestId: sent[0]?.['requestId'],
          ok: true,
          reason: '',
          label: '第 2 轮开始前',
          createdAt: 1234,
        },
      },
    });
    await running;

    const options = lastState(harness.events)['restoreOptions'] as Dict;
    expect(typeof (options['msg-2'] as Dict)['checkedAt']).toBe('number');
    expect(options['msg-2']).toMatchObject({
      file: { ok: true, reason: '', label: '第 2 轮开始前', createdAt: 1234, retry: false },
    });
  });

  it('派活超时没回帧记等太久没回应、可重试', async () => {
    const harness = await makeRestoreHarness({ manualTimers: true });

    const running = harness.start(restoreOptionsOf({}));
    await tick();
    harness.fireTimers();
    await running;

    const options = lastState(harness.events)['restoreOptions'] as Dict;
    expect(typeof (options['msg-1'] as Dict)['checkedAt']).toBe('number');
    expect(options['msg-1']).toMatchObject({
      file: { ok: false, reason: '等太久没回应', retry: true },
    });
  });

  it('查过的句子只留最近 20 条，旧的丢掉', async () => {
    const harness = await makeRestoreHarness();

    for (let i = 0; i < 21; i += 1) {
      const running = harness.start(restoreOptionsOf({ messageId: `msg-${i}` }));
      await tick();
      const sent = opsOf(harness.events, DISPATCH_COMMAND, 'findRestorePoint');
      const last = sent[sent.length - 1];
      await harness.emit(DISPATCH_STATE, {
        state: {
          restorePoint: {
            requestId: last?.['requestId'],
            ok: true,
            reason: '',
            label: `第 ${i} 轮开始前`,
            createdAt: i,
          },
        },
      });
      await running;
    }

    const options = lastState(harness.events)['restoreOptions'] as Dict;
    expect(Object.keys(options)).toHaveLength(20);
    expect(options['msg-0']).toBeUndefined();
    expect(options['msg-20']).toBeDefined();
  });
});

describe('render-run 服务端重发与乱序', () => {
  it('member/update 的重发与乱序帧只推出两条按轮次排的执行条', async () => {
    const harness = await makeRestoreHarness();
    const payload = (round: number, text: string): Dict => ({
      sessionId: 'sess-dedup',
      memberId: 'member-1',
      round,
      kind: 'message',
      text,
    });
    await harness.emit('member/update', payload(2, '第2轮'));
    await harness.emit('member/update', payload(1, '第1轮'));
    await harness.emit('member/update', payload(1, '第1轮重发'));

    const bars = lastState(harness.events)['bars'] as Dict[];
    expect(bars).toHaveLength(2);
    expect(bars.map((bar) => bar['body'])).toEqual(['第1轮重发', '第2轮']);
    expect(bars.map((bar) => bar['round'])).toEqual([1, 2]);
  });
});

describe('render-run 服务端用量与压缩按轮次分别记条', () => {
  it('第二轮再报用量：按轮次另起一条，两条正文与数字各自对得上', async () => {
    const harness = await makeRestoreHarness();
    const usageOf = (round: number, used: number, size: number): Dict => ({
      sessionId: 'sess-usage',
      memberId: 'member-1',
      round,
      used,
      size,
    });
    await harness.emit('usage/updated', usageOf(1, 10, 100));
    await harness.emit('usage/updated', usageOf(2, 20, 200));

    const bars = (lastState(harness.events)['bars'] as Dict[]).filter(
      (bar) => bar['kind'] === 'usage',
    );
    expect(bars).toHaveLength(2);
    expect(bars.map((bar) => bar['round'])).toEqual([1, 2]);
    expect(bars.map((bar) => bar['used'])).toEqual([10, 20]);
    expect(bars.map((bar) => bar['size'])).toEqual([100, 200]);
    expect(bars.map((bar) => bar['body'])).toEqual(['用量 10/100', '用量 20/200']);
  });

  it('两次压缩：按轮次另起一条，两条正文与 compactionId 各自对得上', async () => {
    const harness = await makeRestoreHarness();
    const compactOf = (round: number, compactionId: string, summary: string): Dict => ({
      sessionId: 'sess-compact',
      memberId: 'member-1',
      round,
      compactionId,
      summary,
    });
    await harness.emit('context/compacted', compactOf(1, 'c1', '第一次压缩摘要'));
    await harness.emit('context/compacted', compactOf(2, 'c2', '第二次压缩摘要'));

    const bars = (lastState(harness.events)['bars'] as Dict[]).filter(
      (bar) => bar['kind'] === 'compaction',
    );
    expect(bars).toHaveLength(2);
    expect(bars.map((bar) => bar['compactionId'])).toEqual(['c1', 'c2']);
    expect(bars.map((bar) => bar['body'])).toEqual(['第一次压缩摘要', '第二次压缩摘要']);
    expect(bars.map((bar) => bar['raw'])).toEqual(['第一次压缩摘要', '第二次压缩摘要']);
  });

  it('同一轮重报：就地更新那一条，正文随 used/size 一起改', async () => {
    const harness = await makeRestoreHarness();
    await harness.emit('usage/updated', {
      sessionId: 'sess-usage',
      memberId: 'member-1',
      round: 1,
      used: 10,
      size: 100,
    });
    await harness.emit('usage/updated', {
      sessionId: 'sess-usage',
      memberId: 'member-1',
      round: 1,
      used: 25,
      size: 250,
    });
    await harness.emit('context/compacted', {
      sessionId: 'sess-usage',
      memberId: 'member-1',
      round: 1,
      compactionId: 'c1',
      summary: '旧摘要',
    });
    await harness.emit('context/compacted', {
      sessionId: 'sess-usage',
      memberId: 'member-1',
      round: 1,
      compactionId: 'c1',
      summary: '新摘要',
    });

    const bars = lastState(harness.events)['bars'] as Dict[];
    const usages = bars.filter((bar) => bar['kind'] === 'usage');
    expect(usages).toHaveLength(1);
    expect(usages[0]).toMatchObject({ used: 25, size: 250, body: '用量 25/250' });
    const compacts = bars.filter((bar) => bar['kind'] === 'compaction');
    expect(compacts).toHaveLength(1);
    expect(compacts[0]).toMatchObject({ compactionId: 'c1', body: '新摘要', raw: '新摘要' });
  });

  it('同一轮两次压缩只要编号不同就各记一条', async () => {
    const harness = await makeRestoreHarness();
    const compactOf = (compactionId: string, summary: string): Dict => ({
      sessionId: 'sess-compact2',
      memberId: 'member-1',
      round: 3,
      compactionId,
      summary,
    });
    await harness.emit('context/compacted', compactOf('c1', '摘要一'));
    await harness.emit('context/compacted', compactOf('c2', '摘要二'));

    const bars = (lastState(harness.events)['bars'] as Dict[]).filter(
      (bar) => bar['kind'] === 'compaction',
    );
    expect(bars).toHaveLength(2);
    expect(bars.map((bar) => bar['compactionId'])).toEqual(['c1', 'c2']);
    expect(bars.map((bar) => bar['body'])).toEqual(['摘要一', '摘要二']);
  });
});

describe('render-run 会话被删后不再写回', () => {
  it('删会话后迟到的更新和状态命令都推不出这一会话的帧', async () => {
    const harness = await makeRestoreHarness();
    const update = (sessionId: string, round: number, text: string): Dict => ({
      sessionId,
      memberId: 'member-1',
      round,
      kind: 'message',
      text,
    });

    await harness.emit('member/update', update('sess-gone', 1, '删除前'));
    const bars = lastState(harness.events)['bars'] as Dict[];
    expect(bars.map((bar) => bar['body'])).toEqual(['删除前']);

    await harness.emit('groups/session-deleted', {
      type: 'groups/session-deleted',
      pluginId: 'groups',
      sessionId: 'sess-gone',
      memberIds: ['member-1'],
    });
    const countAfterDelete = harness.events.filter(
      (item) => item.event === RENDER_RUN_STATE,
    ).length;

    await harness.emit('member/update', update('sess-gone', 2, '删除后迟到'));
    await harness.emit('member/update', update('sess-gone~member-1', 3, '成员拼号迟到'));
    await harness.emit(RENDER_RUN_COMMAND, { op: 'state', sessionId: 'sess-gone' });

    // 快照已清掉：普通帧、成员拼号帧、只读状态命令都推不出这一会话的状态帧。
    expect(
      harness.events.filter((item) => item.event === RENDER_RUN_STATE).slice(countAfterDelete),
    ).toHaveLength(0);

    // 别的会话照常出帧，确认只是这一个会话被挡住。
    await harness.emit(RENDER_RUN_COMMAND, { op: 'state', sessionId: 'sess-live' });
    const live = harness.events
      .filter((item) => item.event === RENDER_RUN_STATE)
      .slice(countAfterDelete);
    expect(live).toHaveLength(1);
    expect((live[0]?.payload['state'] as Dict)['sessionId']).toBe('sess-live');
  });
});
