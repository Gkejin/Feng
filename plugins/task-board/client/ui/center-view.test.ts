/**
 * 右栏任务中心的分组和文字规则：一件活归哪一组、执行人怎么叫、做了多久、为什么还没开始。
 * 这些字符串就是用户看到的话，改一个字都要在这里有对应的一例。
 */
import { describe, expect, it } from 'vitest';
import type { CenterTaskItem } from './session';
import {
  appendFinishedPage,
  changedCountText,
  STOP_WAIT_MS,
  STOPPED_TEXT,
  doerName,
  movedLabel,
  padLatin,
  plainGoal,
  queueReason,
  runningMeta,
  sectionOf,
  spanText,
  stallText,
  stopStateOf,
  stuckReason,
  summaryText,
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
    dispatchRequested: false,
    interrupted: false,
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

  it('主会话、主脑、调度都叫主会话（界面不再说主助手）', () => {
    expect(doerName('主会话', roster({}))).toBe('主会话');
    expect(doerName('主脑', roster({}))).toBe('主会话');
    expect(doerName('scheduler', roster({}))).toBe('主会话');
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

describe('西文名字挨着汉字时空一格', () => {
  it('名字在汉字后面只空后面', () => {
    expect(padLatin('Marvis', 'after')).toBe('Marvis ');
  });

  it('名字在汉字前面只空前面', () => {
    expect(padLatin('Marvis', 'before')).toBe(' Marvis');
  });

  it('两边都挨着汉字就两边都空', () => {
    expect(padLatin('Marvis', 'both')).toBe(' Marvis ');
    expect(padLatin('gpt-4', 'both')).toBe(' gpt-4 ');
  });

  it('中文名字原样，看的是挨着汉字那一头', () => {
    expect(padLatin('阿蜂', 'before')).toBe('阿蜂');
    expect(padLatin('阿蜂', 'after')).toBe('阿蜂');
    expect(padLatin('阿蜂', 'both')).toBe('阿蜂');
    expect(padLatin('1号', 'after')).toBe('1号');
    expect(padLatin('1号', 'before')).toBe(' 1号');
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
      text: '做了 1 小时 5 分钟 · 改测试',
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

  it('联系不上时整行只写多久没联系上', () => {
    const now = 10 * HOUR;
    const task = makeTask({
      claimedAt: now - 30 * MINUTE,
      claimHung: true,
      claimHeartbeatAt: now - 5 * MINUTE,
    });
    expect(runningMeta(task, now)).toEqual({ text: '5 分钟联系不上', warn: true });
    const never = makeTask({ claimedAt: now - 30_000, claimHung: true });
    expect(runningMeta(never, now)).toEqual({ text: '1 分钟联系不上', warn: true });
  });

  it('很久没动静时整行只写多久没动静，不知道就说好一阵', () => {
    const now = 10 * HOUR;
    const task = makeTask({
      claimedAt: now - 20 * MINUTE,
      claimStalled: true,
      claimDoing: '改测试',
      claimDoingSince: now - 10 * MINUTE,
    });
    expect(runningMeta(task, now)).toEqual({ text: '10 分钟没动静', warn: true });
    const quiet = makeTask({ claimedAt: now - 20 * MINUTE, claimStalled: true });
    expect(runningMeta(quiet, now)).toEqual({ text: '好一阵没动静', warn: true });
  });
});

describe('卡在哪', () => {
  it('合不进去只回一句，原始报错不进行里', () => {
    expect(
      stuckReason(makeTask({ mergeStatus: 'blocked', stuckReason: '冲突在 3 个文件' }), '阿蜂'),
    ).toBe('改动没合进去');
  });

  it('失联的说是谁长时间没回音，西文名字空一格', () => {
    expect(stuckReason(makeTask({ status: 'lost' }), 'Claude')).toBe('Claude 长时间没回音');
    expect(stuckReason(makeTask({ status: 'lost' }), '阿蜂')).toBe('阿蜂长时间没回音');
  });

  it('待重排的说是谁没能做完、等主会话重新安排', () => {
    expect(stuckReason(makeTask({ status: 'replan' }), 'Claude')).toBe(
      'Claude 没能做完，等主会话重新安排',
    );
    expect(stuckReason(makeTask({ status: 'replan' }), '阿蜂')).toBe(
      '阿蜂没能做完，等主会话重新安排',
    );
  });

  it('成员自己报的原因照写，没写就说没写原因', () => {
    expect(stuckReason(makeTask({ stuckReason: '缺一份配置' }), '阿蜂')).toBe('缺一份配置');
    expect(stuckReason(makeTask({}), '阿蜂')).toBe('没写原因');
  });
});

describe('排队的为什么还没开始', () => {
  const context = {
    nameOf: (id: string) => (id === 'm1' ? '阿蜂' : id === 'marvis' ? 'Marvis' : id),
  };
  const ref = { id: 't0', title: '后端' };

  it('界面发的粗任务等主会话补步骤', () => {
    expect(queueReason(makeTask({ needsSplit: true, blockedKind: 'dependency' }), context)).toBe(
      '等主会话补步骤',
    );
  });

  it('按后端给的种类说', () => {
    expect(queueReason(makeTask({ blockedKind: 'dependency', blockedRefs: [ref] }), context)).toBe(
      '等《后端》做完',
    );
    expect(queueReason(makeTask({ blockedKind: 'dependency' }), context)).toBe('等前面的任务做完');
    expect(queueReason(makeTask({ blockedKind: 'dependency', blockedRefs: [ref] }), context)).toBe(
      '等《后端》做完',
    );
    expect(
      queueReason(makeTask({ blockedKind: 'voidedDependency', blockedRefs: [ref] }), context),
    ).toBe('等的《后端》已取消，等主会话重新安排');
    expect(queueReason(makeTask({ blockedKind: 'voidedDependency' }), context)).toBe(
      '等的那个任务已取消，等主会话重新安排',
    );
    expect(queueReason(makeTask({ blockedKind: 'scope', blockedRefs: [ref] }), context)).toBe(
      '和《后端》改同一批文件',
    );
    expect(queueReason(makeTask({ blockedKind: 'scope' }), context)).toBe(
      '要改的文件被别的任务占着',
    );
    expect(queueReason(makeTask({ blockedKind: 'proposal' }), context)).toBe('等主会话点头');
  });

  it('关联的件没带标题时不说编号', () => {
    expect(
      queueReason(
        makeTask({ blockedKind: 'dependency', blockedRefs: [{ id: 't0', title: '' }] }),
        context,
      ),
    ).toBe('等前面的任务做完');
    expect(
      queueReason(
        makeTask({ blockedKind: 'scope', blockedRefs: [{ id: 't0', title: '' }] }),
        context,
      ),
    ).toBe('要改的文件被别的任务占着');
  });

  it('指定了成员就说在等哪个成员空出来', () => {
    expect(queueReason(makeTask({ blockedKind: 'pinned', pinnedMember: 'm1' }), context)).toBe(
      '指定给阿蜂，等它空出来',
    );
    expect(queueReason(makeTask({ blockedKind: 'pinned', pinnedMember: 'marvis' }), context)).toBe(
      '指定给 Marvis，等它空出来',
    );
    expect(queueReason(makeTask({ blockedKind: 'pinned' }), context)).toBe(
      '指定了成员，等它空出来',
    );
  });

  it('老后端没给种类时用它的老句子，暂停的说法不当原因', () => {
    expect(queueReason(makeTask({ blocked: '上一件还没完' }), context)).toBe('上一件还没完');
    expect(
      queueReason(
        makeTask({ blocked: '待恢复安排', pinnedMember: 'm1', dispatchRequested: true }),
        context,
      ),
    ).toBe('指定给阿蜂，等它空出来');
  });

  it('什么原因都没有时看有没有人点名派过：没派过等主会话或你派，派过的等空位', () => {
    expect(queueReason(makeTask({}), context)).toBe('等主会话或你派');
    expect(queueReason(makeTask({ dispatchRequested: true }), context)).toBe('等空位');
  });
});

describe('换组时原地标的那句', () => {
  it('每种挪组都有自己的说法', () => {
    expect(movedLabel(makeTask(), 'running')).toBe('已开工');
    expect(movedLabel(makeTask(), 'review')).toBe('刚交回');
    expect(movedLabel(makeTask(), 'stuck')).toBe('卡住');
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
  const context = { nameOf: (id: string) => id };

  it('已回到排队的件在排队原因里写停下了，不在记号里的照旧', () => {
    expect(queueReason(makeTask({ id: 't1' }), { ...context, stopped: new Set(['t1']) })).toBe(
      STOPPED_TEXT,
    );
    const sent = makeTask({ id: 't1', dispatchRequested: true });
    expect(queueReason(sent, { ...context, stopped: new Set(['t2']) })).toBe('等空位');
    expect(queueReason(sent, context)).toBe('等空位');
    const waiting = makeTask({ id: 't1', blockedKind: 'dependency' });
    expect(queueReason(waiting, { ...context, stopped: new Set(['t1']) })).toBe(STOPPED_TEXT);
    expect(queueReason(waiting, context)).toBe('等前面的任务做完');
  });

  it('挪回排队时标已停下，不带这个记号还是回到排队', () => {
    expect(movedLabel(makeTask(), 'queued', true)).toBe('已停下');
    expect(movedLabel(makeTask(), 'queued')).toBe('回到排队');
  });
});

describe('停下的记号现在算什么', () => {
  const now = 10 * HOUR;
  const mark = { sessionId: 's1', claimedAt: 5, at: now };

  it('件已经不在列表里回空串', () => {
    expect(stopStateOf(undefined, mark, now)).toBe('');
  });

  it('排队的只认后端记的停住，本机记号不算', () => {
    expect(stopStateOf(makeTask({ status: 'open', held: true }), undefined, now)).toBe('stopped');
    expect(stopStateOf(makeTask({ status: 'open', held: true }), mark, now)).toBe('stopped');
    expect(stopStateOf(makeTask({ status: 'open', held: false }), mark, now)).toBe('');
    expect(stopStateOf(makeTask({ status: 'open', held: false }), undefined, now)).toBe('');
  });

  it('还是那次领取、没等太久是正在停，等够一分钟就回空串', () => {
    const claimed = makeTask({ status: 'claimed', claimedAt: 5 });
    expect(stopStateOf(claimed, mark, now + STOP_WAIT_MS - 1)).toBe('stopping');
    expect(stopStateOf(claimed, mark, now + STOP_WAIT_MS)).toBe('');
  });

  it('换了人领、没记号都不认这个记号', () => {
    expect(stopStateOf(makeTask({ status: 'claimed', claimedAt: 6 }), mark, now)).toBe('');
    expect(stopStateOf(makeTask({ status: 'claimed', claimedAt: 5 }), undefined, now)).toBe('');
  });

  it('交回、取消的件不算停下', () => {
    expect(stopStateOf(makeTask({ status: 'submitted', held: true }), mark, now)).toBe('');
    expect(stopStateOf(makeTask({ status: 'cancelled', held: true }), mark, now)).toBe('');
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

describe('页头概况', () => {
  it('为零的那截不写，按等你处理、在做、排队、待验收的顺序', () => {
    expect(summaryText({ waiting: 2, running: 3, queued: 0, review: 1 })).toBe(
      '等你处理 2 · 在做 3 · 待验收 1',
    );
  });

  it('全为零写没有在办的事', () => {
    expect(summaryText({ waiting: 0, running: 0, queued: 0, review: 0 })).toBe('没有在办的事');
  });
});

describe('已结束翻页接上一页', () => {
  it('翻页前刚有一件做完，新的一页第一件和上一页最后一件重了：只留一份', () => {
    const page1 = [makeTask({ id: 'a' }), makeTask({ id: 'b' })];
    const page2 = [makeTask({ id: 'b' }), makeTask({ id: 'c' })];
    expect(appendFinishedPage(page1, page2).map((item) => item.id)).toEqual(['a', 'b', 'c']);
  });
});

describe('待验收、已结束行写改了几个文件', () => {
  it('报了改动写「改了 N 个文件」，超过 20 个也写全数', () => {
    const files = (count: number) => Array.from({ length: count }, (_, i) => `src/f${i}.ts`);
    expect(changedCountText(makeTask({ status: 'submitted', changedFiles: files(3) }))).toBe(
      '改了 3 个文件',
    );
    expect(changedCountText(makeTask({ status: 'done', changedFiles: files(25) }))).toBe(
      '改了 25 个文件',
    );
  });

  it('一个没改：只读件写「没改文件」，不是只读的写「没报改了什么」，不写「改了 0 个文件」', () => {
    expect(changedCountText(makeTask({ status: 'done', readOnly: true, changedFiles: [] }))).toBe(
      '没改文件',
    );
    expect(changedCountText(makeTask({ status: 'submitted', changedFiles: [] }))).toBe(
      '没报改了什么',
    );
  });

  it('已取消的不写文件数', () => {
    expect(changedCountText(makeTask({ status: 'cancelled', changedFiles: ['a.ts'] }))).toBe('');
  });
});

describe('目标正文不露路径和行号（走查第 45 条）', () => {
  it('路径只留文件名，「第 N-M 行」去掉', () => {
    expect(
      plainGoal('改 apps/ui/src/components/settings/DispatchRules.tsx 第 1014-1025 行的说法'),
    ).toBe('改 DispatchRules.tsx 的说法');
  });
  it('文件名后挂的 :行号、#L 行号去掉，Windows 路径也只留文件名', () => {
    expect(plainGoal('看 src/a.ts:12-30 和 docs/方案/云端待办.md')).toBe('看 a.ts 和 云端待办.md');
    expect(plainGoal('见 C:\\demo\\src\\x.ts#L3-L9 再说，第3行。')).toBe('见 x.ts 再说。');
  });
  it('网址、没有目录的名字、普通句子原样留着', () => {
    expect(plainGoal('参考 https://example.com/a/b.html 写')).toBe(
      '参考 https://example.com/a/b.html 写',
    );
    expect(plainGoal('把 README.md 读一遍')).toBe('把 README.md 读一遍');
    expect(plainGoal('整理一下设置页的说法')).toBe('整理一下设置页的说法');
  });
});
