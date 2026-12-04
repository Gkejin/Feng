/**
 * 右栏任务中心的分组和文字规则：一件活归哪一组、执行人怎么叫、做了多久、为什么还没开始。
 * 这些字符串就是用户看到的话，改一个字都要在这里有对应的一例。
 */
import { describe, expect, it } from 'vitest';
import type { CenterTaskItem } from './session';
import {
  STOP_WAIT_MS,
  STOPPED_TEXT,
  doerName,
  movedLabel,
  queueReason,
  runningMeta,
  sectionOf,
  spanText,
  stallText,
  stopStateOf,
} from './center-view';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function makeTask(overrides: Partial<CenterTaskItem> = {}): CenterTaskItem {
  return {
    id: 't1',
    parentId: '',
    title: '改测试',
    goal: '',
    repoPath: '/示例/仓库',
    status: 'open',
    statusLabel: '',
    version: 1,
    versionNote: '',
    writeScope: [],
    workspacePath: '',
    readOnly: false,
    steps: [],
    verify: '',
    blocked: '',
    needsSplit: false,
    held: false,
    claimMemberId: '',
    claimBySelf: false,
    claimedAt: 0,
    leaseLeftMs: null,
    progressText: '',
    progressAt: 0,
    progressBy: '',
    lastMemberId: '',
    attempt: 1,
    submissionSummary: '',
    submissionCommit: '',
    submissionBranch: '',
    drafts: [],
    changedFiles: [],
    artifacts: [],
    diffs: {},
    reviewVerdict: '',
    reviewNote: '',
    stuckReason: '',
    cancelReason: '',
    mergeStatus: '',
    mergeError: '',
    updatedAt: 0,
    createdAt: 0,
    finishedAt: 0,
    submittedAt: 0,
    container: false,
    dependsOn: [],
    pinnedMember: '',
    proposal: false,
    blockedKind: '',
    blockedRefs: [],
    claimSessionId: '',
    lastSessionId: '',
    claimHung: false,
    claimStalled: false,
    claimDoing: '',
    claimDoingSince: 0,
    claimHeartbeatAt: 0,
    taskType: '',
    activeMs: 0,
    usageInput: 0,
    usageCost: 0,
    usageCurrency: '',
    tokenReported: false,
    costReported: false,
    ...overrides,
  };
}

describe('一件活归哪一组', () => {
  it('只当分组的上级不单列', () => {
    expect(sectionOf(makeTask({ container: true, status: 'claimed' }))).toBe('hidden');
  });

  it('等本人的看任务类型，老数据看标题前缀', () => {
    expect(sectionOf(makeTask({ taskType: '等本人', status: 'claimed' }))).toBe('user');
    expect(sectionOf(makeTask({ title: '等本人：定一下配色', status: 'open' }))).toBe('user');
    expect(sectionOf(makeTask({ title: '等本人:用半角冒号也算' }))).toBe('user');
  });

  it('卡住、要重排、没回音的都在卡住那组', () => {
    expect(sectionOf(makeTask({ status: 'stuck' }))).toBe('stuck');
    expect(sectionOf(makeTask({ status: 'replan' }))).toBe('stuck');
    expect(sectionOf(makeTask({ status: 'lost' }))).toBe('stuck');
  });

  it('改不进去的件也算卡住，哪怕已经验收过', () => {
    expect(sectionOf(makeTask({ status: 'accepted', mergeStatus: 'blocked' }))).toBe('stuck');
    expect(sectionOf(makeTask({ status: 'open', mergeStatus: 'blocked' }))).toBe('stuck');
  });

  it('在做的、排队的、待验收的各归一组', () => {
    expect(sectionOf(makeTask({ status: 'claimed' }))).toBe('running');
    expect(sectionOf(makeTask({ status: 'open' }))).toBe('queued');
    expect(sectionOf(makeTask({ status: 'submitted' }))).toBe('review');
  });

  it('验收过了还在合的是待验收，合完和取消的算已结束', () => {
    expect(sectionOf(makeTask({ status: 'accepted', mergeStatus: 'pending' }))).toBe('review');
    expect(sectionOf(makeTask({ status: 'accepted', mergeStatus: 'merged' }))).toBe('finished');
    expect(sectionOf(makeTask({ status: 'accepted' }))).toBe('finished');
    expect(sectionOf(makeTask({ status: 'cancelled' }))).toBe('finished');
  });

  it('认不出的状态不露出来', () => {
    expect(sectionOf(makeTask({ status: '说不上来的状态' }))).toBe('hidden');
  });
});

describe('执行人怎么叫', () => {
  const roster = (labels: Readonly<Record<string, string>>) => (id: string) => labels[id] ?? '';

  it('名单里有标签就用标签', () => {
    expect(doerName('m1', roster({ m1: '阿蜂' }))).toBe('阿蜂');
  });

  it('主会话、主脑、调度都叫主助手', () => {
    expect(doerName('主会话', roster({}))).toBe('主助手');
    expect(doerName('主脑', roster({}))).toBe('主助手');
    expect(doerName('scheduler', roster({}))).toBe('主助手');
  });

  it('全小写英文编号查不到名单的写未知成员', () => {
    expect(doerName('member-01', roster({}))).toBe('未知成员');
    expect(doerName('claude-code', roster({}))).toBe('未知成员');
    expect(doerName('', roster({}))).toBe('未知成员');
    expect(doerName('   ', roster({}))).toBe('未知成员');
    // 名单里的标签和编号一模一样时等于没标签，还是按内部编号藏起来。
    expect(doerName('m2', roster({ m2: 'm2' }))).toBe('未知成员');
  });

  it('别的原样写', () => {
    expect(doerName('Antigravity', roster({}))).toBe('Antigravity');
    expect(doerName('  Antigravity  ', roster({}))).toBe('Antigravity');
  });
});

describe('一段时长怎么说', () => {
  it('不到 1 分钟回空串', () => {
    expect(spanText(59_000)).toBe('');
    expect(spanText(0)).toBe('');
    expect(spanText(-5_000)).toBe('');
  });

  it('不到 1 小时按分钟', () => {
    expect(spanText(5 * MINUTE)).toBe('5 分钟');
    expect(spanText(59 * MINUTE)).toBe('59 分钟');
  });

  it('过了 1 小时带小时和零头', () => {
    expect(spanText(65 * MINUTE)).toBe('1 小时 5 分钟');
    expect(spanText(3 * HOUR)).toBe('3 小时');
  });

  it('按天算', () => {
    expect(spanText(2 * 24 * HOUR)).toBe('2 天');
    expect(spanText(23 * HOUR)).toBe('23 小时');
  });
});

describe('进行中那一行', () => {
  it('做了多久配最新一句进展', () => {
    const now = 10 * HOUR;
    const task = makeTask({
      status: 'claimed',
      claimedAt: now - 65 * MINUTE,
      claimDoing: '改测试',
      claimDoingSince: now - 5 * MINUTE,
    });
    expect(runningMeta(task, now)).toEqual({
      text: '做了 1 小时 5 分钟 · 改测试 5 分钟',
      warn: false,
    });
  });

  it('进展那句比「正在做」新时用进展那句', () => {
    const now = 10 * HOUR;
    const task = makeTask({
      claimedAt: now - 3 * HOUR,
      progressText: '跑用例',
      progressAt: now - 2 * MINUTE,
      claimDoing: '改代码',
      claimDoingSince: now - 10 * MINUTE,
    });
    expect(runningMeta(task, now)).toEqual({ text: '做了 3 小时 · 跑用例', warn: false });
  });

  it('刚领上没到 1 分钟说刚开始', () => {
    const now = 10 * HOUR;
    expect(runningMeta(makeTask({ claimedAt: now - 30_000 }), now)).toEqual({
      text: '刚开始',
      warn: false,
    });
    expect(runningMeta(makeTask({}), now)).toEqual({ text: '', warn: false });
  });

  it('联系不上的换警示色并说多久没联系上', () => {
    const now = 10 * HOUR;
    const task = makeTask({
      claimedAt: now - 30 * MINUTE,
      claimHung: true,
      claimHeartbeatAt: now - 2 * MINUTE,
    });
    expect(runningMeta(task, now)).toEqual({
      text: '做了 30 分钟 · 2 分钟联系不上',
      warn: true,
    });
    const never = makeTask({ claimedAt: now - 30_000, claimHung: true });
    expect(runningMeta(never, now)).toEqual({ text: '刚开始 · 1 分钟联系不上', warn: true });
  });

  it('很久没动静的换警示色并带上这一步做了多久', () => {
    const now = 10 * HOUR;
    const task = makeTask({
      claimedAt: now - 20 * MINUTE,
      claimStalled: true,
      claimDoing: '改测试',
      claimDoingSince: now - 5 * MINUTE,
    });
    expect(runningMeta(task, now)).toEqual({
      text: '做了 20 分钟 · 改测试，5 分钟没动静',
      warn: true,
    });
    const quiet = makeTask({ claimedAt: now - 20 * MINUTE, claimStalled: true });
    expect(runningMeta(quiet, now)).toEqual({
      text: '做了 20 分钟 · 好一阵没动静',
      warn: true,
    });
  });
});

describe('排队的为什么还没开始', () => {
  const context = {
    paused: false,
    nameOf: (id: string) => (id === 'm1' ? '阿蜂' : id),
  };
  const ref = { id: 't0', title: '后端' };

  it('界面发的粗任务等主助手补步骤', () => {
    expect(queueReason(makeTask({ needsSplit: true, blockedKind: 'dependency' }), context)).toBe(
      '等主助手补步骤',
    );
  });

  it('按后端给的种类说', () => {
    expect(queueReason(makeTask({ blockedKind: 'dependency', blockedRefs: [ref] }), context)).toBe(
      '等《后端》做完',
    );
    expect(queueReason(makeTask({ blockedKind: 'dependency' }), context)).toBe('等前面的件做完');
    expect(queueReason(makeTask({ blockedKind: 'dependency', blockedRefs: [ref] }), context)).toBe(
      '等《后端》做完',
    );
    expect(
      queueReason(makeTask({ blockedKind: 'voidedDependency', blockedRefs: [ref] }), context),
    ).toBe('等的《后端》已取消，等主助手重新安排');
    expect(queueReason(makeTask({ blockedKind: 'voidedDependency' }), context)).toBe(
      '等的那件已取消，等主助手重新安排',
    );
    expect(queueReason(makeTask({ blockedKind: 'scope', blockedRefs: [ref] }), context)).toBe(
      '和《后端》改同一批文件',
    );
    expect(queueReason(makeTask({ blockedKind: 'scope' }), context)).toBe('要改的文件被别的件占着');
    expect(queueReason(makeTask({ blockedKind: 'proposal' }), context)).toBe('等主助手点头');
  });

  it('没标题的件用编号认', () => {
    expect(
      queueReason(
        makeTask({ blockedKind: 'dependency', blockedRefs: [{ id: 't0', title: '' }] }),
        context,
      ),
    ).toBe('等《t0》做完');
  });

  it('指定了成员就说在等哪个成员空出来', () => {
    expect(queueReason(makeTask({ blockedKind: 'pinned', pinnedMember: 'm1' }), context)).toBe(
      '指定给阿蜂，等它空出来',
    );
    expect(queueReason(makeTask({ blockedKind: 'pinned' }), context)).toBe(
      '指定了成员，等它空出来',
    );
  });

  it('老后端没给种类时用它的老句子，暂停的说法不当原因', () => {
    expect(queueReason(makeTask({ blocked: '上一件还没完' }), context)).toBe('上一件还没完');
    expect(queueReason(makeTask({ blocked: '待恢复安排', pinnedMember: 'm1' }), context)).toBe(
      '指定给阿蜂，等它空出来',
    );
  });

  it('什么原因都没有时看自动派活开没开', () => {
    expect(queueReason(makeTask({}), { ...context, paused: true })).toBe('自动派给成员关着');
    expect(queueReason(makeTask({}), context)).toBe('等空位');
  });
});

describe('换组时原地标的那句', () => {
  it('每种挪组都有自己的说法', () => {
    expect(movedLabel(makeTask(), 'running')).toBe('已开工');
    expect(movedLabel(makeTask(), 'review')).toBe('刚交回');
    expect(movedLabel(makeTask(), 'stuck')).toBe('卡住了');
    expect(movedLabel(makeTask(), 'queued')).toBe('回到排队');
    expect(movedLabel(makeTask({ status: 'accepted' }), 'finished')).toBe('刚做完');
    expect(movedLabel(makeTask({ status: 'cancelled' }), 'finished')).toBe('已取消');
  });

  it('挪到不标的那几组回空串', () => {
    expect(movedLabel(makeTask(), 'user')).toBe('');
    expect(movedLabel(makeTask(), 'hidden')).toBe('');
  });
});

describe('点了「停下」的件', () => {
  const context = { paused: false, nameOf: (id: string) => id };

  it('已回到排队的件在排队原因里写停下了，不在记号里的照旧', () => {
    expect(queueReason(makeTask({ id: 't1' }), { ...context, stopped: new Set(['t1']) })).toBe(
      STOPPED_TEXT,
    );
    expect(queueReason(makeTask({ id: 't1' }), { ...context, stopped: new Set(['t2']) })).toBe(
      '等空位',
    );
    expect(queueReason(makeTask({ id: 't1' }), context)).toBe('等空位');
    const waiting = makeTask({ id: 't1', blockedKind: 'dependency' });
    expect(queueReason(waiting, { ...context, stopped: new Set(['t1']) })).toBe(STOPPED_TEXT);
    expect(queueReason(waiting, context)).toBe('等前面的件做完');
  });

  it('挪回排队时标已停下，不带这个记号还是回到排队', () => {
    expect(movedLabel(makeTask(), 'queued', true)).toBe('已停下');
    expect(movedLabel(makeTask(), 'queued')).toBe('回到排队');
  });
});

describe('停下的记号现在算什么', () => {
  const now = 10 * HOUR;

  it('没记号、件已经不在列表里都回空串', () => {
    expect(stopStateOf(makeTask({ status: 'open' }), undefined, now)).toBe('');
    expect(stopStateOf(undefined, { sessionId: 's1', claimedAt: 5, at: now }, now)).toBe('');
  });

  it('后端记着停住的排队件，就算没有本机记号也算停下', () => {
    expect(stopStateOf(makeTask({ status: 'open', held: true }), undefined, now)).toBe('stopped');
  });

  it('没停住又没记号还是空串', () => {
    expect(stopStateOf(makeTask({ status: 'open', held: false }), undefined, now)).toBe('');
  });

  it('回到排队、还是停的那个会话就是停下了，换了会话不算', () => {
    const mark = { sessionId: 's1', claimedAt: 5, at: now };
    expect(stopStateOf(makeTask({ status: 'open', lastSessionId: 's1' }), mark, now)).toBe(
      'stopped',
    );
    expect(stopStateOf(makeTask({ status: 'open', lastSessionId: 's2' }), mark, now)).toBe('');
  });

  it('记号没记会话（不知道停的是哪一次）时，回到排队就算停下了', () => {
    const mark = { sessionId: '', claimedAt: 0, at: now };
    expect(stopStateOf(makeTask({ status: 'open', lastSessionId: 's9' }), mark, now)).toBe(
      'stopped',
    );
  });

  it('还是那次领取、没等太久是正在停，等够一分钟就回空串', () => {
    const mark = { sessionId: 's1', claimedAt: 5, at: now };
    const claimed = makeTask({ status: 'claimed', claimedAt: 5 });
    expect(stopStateOf(claimed, mark, now + STOP_WAIT_MS - 1)).toBe('stopping');
    expect(stopStateOf(claimed, mark, now + STOP_WAIT_MS)).toBe('');
  });

  it('换了人领（那次领取的开工时刻不同）就不认这个记号了', () => {
    const mark = { sessionId: 's1', claimedAt: 5, at: now };
    expect(stopStateOf(makeTask({ status: 'claimed', claimedAt: 6 }), mark, now)).toBe('');
  });
});

describe('派活停摆那句', () => {
  const now = 10 * HOUR;

  it('没停摆回空串', () => {
    expect(stallText(null, now)).toBe('');
    expect(stallText(undefined, now)).toBe('');
  });

  it('不到 1 分钟只回原因', () => {
    expect(stallText({ since: now - 59_000, reason: '没成员能接' }, now)).toBe('没成员能接');
  });

  it('停了 12 分钟带上停了多久', () => {
    expect(stallText({ since: now - 12 * MINUTE, reason: '没成员能接' }, now)).toBe(
      '没成员能接 · 停了 12 分钟',
    );
  });
});
