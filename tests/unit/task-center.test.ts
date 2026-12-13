import { describe, expect, it } from 'vitest';
import {
  accept,
  attachWorktree,
  blockedReason,
  cancel,
  claim,
  createCenter,
  current,
  edit,
  followUpOf,
  heartbeat,
  HUNG_AFTER_MS,
  HUNG_RELEASE_MS,
  MAX_CLAIM_MS,
  DEFAULT_DOING_TIMEOUT_MS,
  EXIT_TAIL_LIMIT,
  LEASE_MS,
  mergeDone,
  processExited,
  publish,
  REVIEW_NUDGE_MS,
  reassign,
  recordUsage,
  reopen,
  reject,
  renew,
  requeue,
  scopesOverlap,
  sessionFailed,
  SELF_LEASE_MS,
  setPaused,
  SCHEDULER_AWAY_MS,
  startBySelf,
  snapshotOf,
  stuck,
  submit,
  sweep,
  taskCard,
  TITLE_MAX,
  viewCenter,
  watchAlert,
  watchDecision,
  WATCH_ALERT_REPEAT_MS,
  type ActionResult,
  type Center,
  type CenterSnapshot,
  type CenterTask,
} from '../../plugins/task-board/center.mjs';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

// 看门狗那两个导出还没写进 center.d.mts：按仓库里已有的写法收窄一次类型，运行时用的就是真函数。
const { nextWatchDeadline, REAL_ACTIVITY_LOST_MS } =
  (await import('../../plugins/task-board/center.mjs')) as unknown as {
    nextWatchDeadline: (center: Center, now: number) => number | null;
    REAL_ACTIVITY_LOST_MS: number;
  };

const scheduler = { role: 'scheduler', memberId: 'main-brain' } as const;
const dispatcher = { role: 'dispatcher' } as const;
const user = { role: 'user' } as const;
const NOW = 1_000_000;

function leaf(extra: Record<string, unknown> = {}) {
  return {
    title: '改登录页',
    goal: '登录按钮点了有反应',
    repoPath: 'D:/仓库',
    writeScope: ['src/login'],
    steps: ['改 src/login/Button.tsx 的点击处理', '跑单测'],
    verify: 'npx vitest run src/login',
    ...extra,
  };
}

function published(center: Center, extra: Record<string, unknown> = {}): string {
  const result = publish(center, scheduler, leaf(extra), NOW);
  expect(result.error).toBe('');
  return result.task!.id;
}

function claimFor(center: Center, memberId: string, sessionId = `${memberId}-s1`) {
  return claim(center, dispatcher, { memberId, sessionId }, NOW);
}

describe('任务中心：发布和改', () => {
  it('写得不够清楚的不让发布：缺什么写什么', () => {
    const center = createCenter();
    const result = publish(center, scheduler, { title: '改一下', writeScope: [] }, NOW);
    expect(result.ok).toBe(false);
    expect(result.error).toContain('要做成什么');
    expect(result.error).toContain('步骤');
    expect(result.error).toContain('怎么验');
    expect(result.error).toContain('改哪些文件');
    // 只读的活不用写范围。
    expect(publish(center, scheduler, leaf({ writeScope: [], readOnly: true }), NOW).ok).toBe(true);
  });

  it('steps 传成字符串报类型不对，不先兜成空值再报缺步骤', () => {
    const center = createCenter();
    const result = publish(center, scheduler, leaf({ steps: '改 Button.tsx，再跑单测' }), NOW);
    expect(result.ok).toBe(false);
    expect(result.error).toContain('steps 要写成字符串数组，收到的是字符串');
    expect(result.error).not.toContain('缺步骤');
    expect(center.tasks.size).toBe(0);
  });

  it('writeScope 传成字符串报类型不对，不先兜成空值再报缺改哪些文件', () => {
    const center = createCenter();
    const result = publish(center, scheduler, leaf({ writeScope: 'src/login' }), NOW);
    expect(result.ok).toBe(false);
    expect(result.error).toContain('writeScope 要写成字符串数组，收到的是字符串');
    expect(result.error).not.toContain('缺改哪些文件');
    expect(center.tasks.size).toBe(0);
  });

  it('readOnly 传成字符串报类型不对，不静默变成 false', () => {
    const center = createCenter();
    const result = publish(center, scheduler, leaf({ readOnly: 'true' }), NOW);
    expect(result.ok).toBe(false);
    expect(result.error).toContain('readOnly 要写成 true 或 false，收到的是字符串');
    expect(center.tasks.size).toBe(0);
  });

  it('发布只有调度和界面能做，辅助蜂群、派活程序不行；改任务还是只有调度', () => {
    const center = createCenter();
    expect(publish(center, { role: 'executor', memberId: 'feng' }, leaf(), NOW).error).toContain(
      '执行不能做这件事',
    );
    expect(publish(center, { role: 'dispatcher' }, leaf(), NOW).ok).toBe(false);
    // 界面发得全的照常能发，不需要等拆。
    expect(publish(center, user, leaf(), NOW).ok).toBe(true);
    expect(publish(center, scheduler, leaf(), NOW).ok).toBe(true);
    expect(
      edit(center, user, { taskId: 't1', changes: { goal: '改主意了' }, note: '界面改' }, NOW)
        .error,
    ).toContain('用户不能做这件事');
  });

  it('界面只写标题也能发布：标待主助手拆、状态照常待领，主助手补全后清掉', () => {
    const center = createCenter();
    // 标题是底线：连标题都没有还是不让发。
    expect(publish(center, user, { goal: '顺手改一下' }, NOW).error).toContain('标题');
    const result = publish(center, user, { title: '改一下登录页' }, NOW);
    expect(result.error).toBe('');
    const id = result.task!.id;
    expect(result.task).toMatchObject({ status: 'open', needsSplit: true, goal: '', steps: [] });
    expect(viewCenter(center, NOW).tasks.find((task) => task.id === id)?.needsSplit).toBe(true);
    // 主助手补全步骤、怎么验、写范围：待拆的标自动清掉，照常能领。
    const filled = edit(
      center,
      scheduler,
      {
        taskId: id,
        changes: {
          goal: '登录按钮点了有反应',
          steps: ['改 src/login/Button.tsx 的点击处理'],
          verify: 'npx vitest run src/login',
          writeScope: ['src/login'],
        },
        note: '界面发得粗，拆细了',
      },
      NOW,
    );
    expect(filled.error).toBe('');
    expect(center.tasks.get(id)?.needsSplit).toBe(false);
    expect(viewCenter(center, NOW).tasks.find((task) => task.id === id)?.needsSplit).toBe(false);
    expect(claimFor(center, 'feng').task?.id).toBe(id);
    // 调度自己发得全的不带待拆标。
    expect(
      publish(center, scheduler, leaf({ title: '另一件', writeScope: ['src/home'] }), NOW).task,
    ).toMatchObject({ needsSplit: false });
  });

  it('往下拆：上级变成分组不能领，领的是下级', () => {
    const center = createCenter();
    const parent = published(center);
    const child = publish(center, scheduler, leaf({ parentId: parent, title: '下级' }), NOW);
    expect(child.changed).toContain(parent);
    const got = claimFor(center, 'feng');
    expect(got.task?.id).toBe(child.task!.id);
    expect(viewCenter(center, NOW).tasks.find((task) => task.id === parent)?.blocked).toBe(
      '有下级，领下级',
    );
  });

  it('依赖不许成环', () => {
    const center = createCenter();
    const a = published(center);
    const b = published(center, { dependsOn: [a], writeScope: ['src/b'] });
    const result = edit(
      center,
      scheduler,
      { taskId: a, changes: { dependsOn: [b] }, note: '倒过来' },
      NOW,
    );
    expect(result.error).toContain('成了环');
  });

  it('作废连下级一起作废，放开占着的文件', () => {
    const center = createCenter();
    const parent = published(center, { container: true });
    const child = published(center, { parentId: parent });
    claimFor(center, 'feng');
    const result = cancel(center, scheduler, { taskId: parent, reason: '需求没了' }, NOW);
    expect(result.changed.sort()).toEqual([child, parent].sort());
    expect(center.tasks.get(child)?.claim).toBeNull();
    expect(cancel(center, scheduler, { taskId: parent, reason: '' }, NOW).error).toContain('原因');
  });

  it('派活程序双写记的几笔不刷新「主助手在场」：带 fromDispatch 的不变，不带才变', () => {
    const center = createCenter();
    expect(center.schedulerSeenAt).toBe(0);
    const mirrored = publish(center, scheduler, leaf({ fromDispatch: true }), NOW);
    expect(mirrored.error).toBe('');
    const toDrop = publish(
      center,
      scheduler,
      leaf({ writeScope: ['src/home'], fromDispatch: true }),
      NOW + 1,
    );
    expect(toDrop.error).toBe('');
    // 主会话其实不在：界面照实显示「主脑不在」。
    expect(center.schedulerSeenAt).toBe(0);
    expect(viewCenter(center, NOW + SCHEDULER_AWAY_MS + 1).schedulerAway).toBe(true);
    // 派活程序替成员验收、作废也是双写记的几笔，同样不算主脑露面。
    const accepted = accept(
      center,
      scheduler,
      { taskId: mirrored.task!.id, note: '成员做完，按会话结果验收', fromDispatch: true },
      NOW + 2,
    );
    expect(accepted.error).toBe('');
    const cancelled = cancel(
      center,
      scheduler,
      { taskId: toDrop.task!.id, reason: '会话中断，没交回结果', fromDispatch: true },
      NOW + 3,
    );
    expect(cancelled.error).toBe('');
    expect(center.schedulerSeenAt).toBe(0);
    // 主脑自己发布一件：这才算在场。
    published(center, { writeScope: ['docs/说明.md'] });
    expect(center.schedulerSeenAt).toBe(NOW);
  });

  it('主脑只查不写也算在场：30 分钟里只列板、翻页、按编号查，界面也不标「主脑不在」', () => {
    let clock = NOW;
    const center = createCenterService({ now: () => clock });
    center.act('publish', scheduler, leaf());
    // 30 分钟里一件都没写：到点了界面本来该标「主脑不在」。
    clock = NOW + SCHEDULER_AWAY_MS + 1;
    expect(center.view().schedulerAway).toBe(true);
    const events = center.view().events.length;
    // 三条查询（列板、翻已结束的页、按编号查）都先记一次露面。
    center.touchScheduler(scheduler);
    expect(center.view().schedulerAway).toBe(false);
    // 只查不写：任务和事件一条没变，也不写盘。
    expect(center.view().tasks).toHaveLength(1);
    expect(center.view().events.length).toBe(events);
  });
});

describe('任务中心：领', () => {
  it('同一批文件同时只有一件在做：撞了就领下一件，前一件交了验收过才放开', () => {
    const center = createCenter();
    const first = published(center, { writeScope: ['src/login'] });
    const clash = published(center, { writeScope: ['src/login/Button.tsx'] });
    const other = published(center, { writeScope: ['src/home'] });
    expect(claimFor(center, 'feng', 's1').task?.id).toBe(first);
    expect(claimFor(center, 'feng', 's2').task?.id).toBe(other);
    expect(claimFor(center, 'feng', 's3').empty).toBe(true);
    expect(viewCenter(center, NOW).tasks.find((task) => task.id === clash)?.blocked).toContain(
      '文件被',
    );
    submit(
      center,
      dispatcher,
      { taskId: first, summary: '改好了', changedFiles: ['src/login/Button.tsx'] },
      NOW,
    );
    // 交了还占着：等验收。
    expect(claimFor(center, 'feng', 's3').empty).toBe(true);
    accept(center, scheduler, { taskId: first }, NOW);
    expect(claimFor(center, 'feng', 's3').task?.id).toBe(clash);
  });

  it('不同仓库的同名路径不算撞；整仓的写范围和谁都撞', () => {
    expect(
      scopesOverlap(
        { repoPath: 'D:/甲', writeScope: ['src'] },
        { repoPath: 'D:/乙', writeScope: ['src'] },
      ),
    ).toBe(false);
    expect(
      scopesOverlap(
        { repoPath: 'D:/甲', writeScope: [''] },
        { repoPath: 'd:\\甲', writeScope: ['docs/a.md'] },
      ),
    ).toBe(true);
    expect(
      scopesOverlap(
        { repoPath: '', writeScope: ['src\\Login'] },
        { repoPath: '', writeScope: ['src/login/x.ts'] },
      ),
    ).toBe(true);
    expect(
      scopesOverlap(
        { repoPath: '', writeScope: ['src/log'] },
        { repoPath: '', writeScope: ['src/login'] },
      ),
    ).toBe(false);
  });

  it('有先后的：前一件通过才能领后一件', () => {
    const center = createCenter();
    const first = published(center, { writeScope: ['a'] });
    const second = published(center, { writeScope: ['b'], dependsOn: [first] });
    expect(claimFor(center, 'feng', 's1').task?.id).toBe(first);
    expect(claimFor(center, 'feng', 's2').empty).toBe(true);
    expect(viewCenter(center, NOW).tasks.find((task) => task.id === second)?.blocked).toContain(
      '等前面',
    );
    submit(center, dispatcher, { taskId: first, changedFiles: ['a/x'] }, NOW);
    accept(center, scheduler, { taskId: first }, NOW);
    expect(claimFor(center, 'feng', 's2').task?.id).toBe(second);
  });

  it('接着同一个会话：排在后面的、调度说接着或读写同一批文件的才接；要新会话、点名别人的不接', () => {
    const center = createCenter();
    const first = published(center, { writeScope: ['src/login'] });
    const same = published(center, { writeScope: ['src/login/Form.tsx'], dependsOn: [first] });
    const other = published(center, { writeScope: ['docs/说明.md'], dependsOn: [first] });
    const told = published(center, {
      writeScope: ['docs/b'],
      dependsOn: [first],
      sessionPolicy: 'continue',
    });
    const fresh = published(center, {
      writeScope: ['src/login/x'],
      dependsOn: [first],
      sessionPolicy: 'new',
    });
    expect(followUpOf(center, first, 'feng')).toBeNull();
    claimFor(center, 'feng');
    submit(center, dispatcher, { taskId: first, changedFiles: ['src/login/a.ts'] }, NOW);
    accept(center, scheduler, { taskId: first }, NOW);
    // 写同一批文件的先接；它领走以后，调度说了接着的接，没说又不沾边的、要新会话的不接。
    expect(followUpOf(center, first, 'feng')?.id).toBe(same);
    claim(center, dispatcher, { memberId: 'feng', sessionId: 'feng-s1', taskId: same }, NOW);
    expect(followUpOf(center, first, 'feng')?.id).toBe(told);
    edit(
      center,
      scheduler,
      { taskId: told, changes: { pinnedMember: 'marvis' }, note: '换给 marvis' },
      NOW,
    );
    expect(followUpOf(center, first, 'feng')).toBeNull();
    expect(center.tasks.get(other)?.status).toBe('open');
    expect(center.tasks.get(fresh)?.status).toBe('open');
  });

  it('工作副本的位置验收后还留着，接着做的带上从哪个提交开始', () => {
    const center = createCenter();
    const id = published(center);
    claimFor(center, 'feng');
    attachWorktree(
      center,
      dispatcher,
      { taskId: id, worktreePath: 'D:/副本/t1', baseCommit: 'abc' },
      NOW,
    );
    submit(center, dispatcher, { taskId: id, changedFiles: ['src/login/a.ts'] }, NOW);
    accept(center, scheduler, { taskId: id }, NOW);
    expect(center.tasks.get(id)?.claim).toBeNull();
    expect(center.tasks.get(id)?.workspace).toEqual({
      path: 'D:/副本/t1',
      baseCommit: 'abc',
      targetBranch: '',
    });
  });

  it('一个会话手上有活就不能再领；点名的只给点名的人；暂停时谁都不领', () => {
    const center = createCenter();
    published(center, { writeScope: ['a'] });
    const pinned = published(center, { writeScope: ['b'], pinnedMember: 'marvis' });
    expect(claimFor(center, 'feng', 's1').ok).toBe(true);
    expect(claimFor(center, 'feng', 's1').error).toContain('先交了再领');
    expect(claimFor(center, 'feng', 's2').empty).toBe(true);
    expect(setPaused(center, user, true, NOW).ok).toBe(true);
    expect(claimFor(center, 'marvis', 'm1').error).toContain('自动派给成员关着');
    setPaused(center, user, false, NOW);
    expect(claimFor(center, 'marvis', 'm1').task?.id).toBe(pinned);
  });

  it('暂停记下谁关的、几点：user 关的 viewCenter 带出 pausedBy/pausedAt', () => {
    const center = createCenter();
    setPaused(center, user, true, NOW);
    expect(center.pausedBy).toBe('user');
    expect(center.pausedAt).toBe(NOW);
    expect(viewCenter(center, NOW).pausedBy).toBe('user');
    expect(viewCenter(center, NOW).pausedAt).toBe(NOW);
  });

  it('暂停记下谁关的、几点：scheduler 关的记 scheduler', () => {
    const center = createCenter();
    setPaused(center, scheduler, true, NOW);
    expect(center.pausedBy).toBe('scheduler');
    expect(center.pausedAt).toBe(NOW);
    expect(viewCenter(center, NOW).pausedBy).toBe('scheduler');
  });

  it('打开时清空谁关的、几点', () => {
    const center = createCenter();
    setPaused(center, user, true, NOW);
    setPaused(center, user, false, NOW + 1);
    expect(center.pausedBy).toBe('');
    expect(center.pausedAt).toBe(0);
    expect(viewCenter(center, NOW + 1).pausedBy).toBe('');
    expect(viewCenter(center, NOW + 1).pausedAt).toBe(0);
  });

  it('存库重载后保留；老快照缺字段按空串和 0', () => {
    const center = createCenter();
    setPaused(center, scheduler, true, NOW);
    const again = createCenter(JSON.parse(JSON.stringify(snapshotOf(center))) as CenterSnapshot);
    expect(again.pausedBy).toBe('scheduler');
    expect(again.pausedAt).toBe(NOW);
    expect(viewCenter(again, NOW).pausedBy).toBe('scheduler');
    const old = createCenter({ paused: true });
    expect(old.pausedBy).toBe('');
    expect(old.pausedAt).toBe(0);
  });
});

describe('任务中心：交、验收、退回', () => {
  it('派活带会话交活：会话 B 交不了会话 A 领的，会话 A 交得了', () => {
    const center = createCenter();
    const id = published(center);
    expect(claim(center, dispatcher, { memberId: 'feng', sessionId: 'A' }, NOW).ok).toBe(true);
    const other = submit(
      center,
      { role: 'dispatcher', sessionId: 'B' },
      { taskId: id, changedFiles: ['src/login/a.ts'] },
      NOW,
    );
    expect(other.ok).toBe(false);
    expect(other.error).toBe('这件不是这个会话领的');
    expect(center.tasks.get(id)?.status).toBe('claimed');
    expect(
      submit(
        center,
        { role: 'dispatcher', sessionId: 'A' },
        { taskId: id, changedFiles: ['src/login/a.ts'] },
        NOW,
      ).ok,
    ).toBe(true);
    expect(center.tasks.get(id)?.status).toBe('submitted');
  });

  it('主助手标的在做没带会话照旧能交；放回队里不受会话限制', () => {
    const center = createCenter();
    const mine = published(center);
    expect(startBySelf(center, scheduler, { taskId: mine, who: 'Claude 主会话' }, NOW).error).toBe(
      '',
    );
    expect(center.tasks.get(mine)?.claim?.bySelf).toBe(true);
    expect(
      submit(center, dispatcher, { taskId: mine, changedFiles: ['src/login/a.ts'] }, NOW).ok,
    ).toBe(true);

    const theirs = published(center, { writeScope: ['docs/说明.md'] });
    expect(claim(center, dispatcher, { memberId: 'feng', sessionId: 'A' }, NOW).ok).toBe(true);
    const requeued = requeue(
      center,
      { role: 'dispatcher', sessionId: 'B' },
      { taskId: theirs, reason: '会话不在了' },
      NOW,
    );
    expect(requeued.ok).toBe(true);
    expect(center.tasks.get(theirs)?.status).toBe('open');
  });

  it('主会话自己做完的待领任务：写明在哪做的就能直接打勾，没写不让过；在做的不能抢着打勾', () => {
    const center = createCenter();
    const mine = published(center);
    expect(accept(center, scheduler, { taskId: mine }, NOW).error).toContain(
      '自做打勾要在 note 写提交号或文件位置',
    );
    const ok = accept(center, scheduler, { taskId: mine, note: '主会话做完，提交 abc1234' }, NOW);
    expect(ok.error).toBe('');
    expect(viewCenter(center, NOW).tasks.find((task) => task.id === mine)?.status).toBe('accepted');

    const record = publish(center, scheduler, { title: '只记事的上级', container: true }, NOW);
    expect(record.error).toBe('');
    expect(
      accept(center, scheduler, { taskId: record.task!.id, note: '调研收进调研资料' }, NOW).error,
    ).toBe('');

    const theirs = published(center, { writeScope: ['src/other'] });
    claimFor(center, 'feng');
    expect(accept(center, scheduler, { taskId: theirs, note: '抢着打勾' }, NOW).error).toContain(
      '还没交',
    );
  });

  it('分组有下级还在做：验收失败，原因里列出没做完的编号', () => {
    const center = createCenter();
    const parent = publish(center, scheduler, { title: '分组', container: true }, NOW).task!.id;
    const done = published(center, { parentId: parent, writeScope: ['a'] });
    const cancelled = published(center, { parentId: parent, writeScope: ['b'] });
    const submitted = published(center, { parentId: parent, writeScope: ['c'] });
    const open = published(center, { parentId: parent, writeScope: ['d'] });
    for (const id of [done, submitted]) {
      claim(center, dispatcher, { memberId: 'feng', sessionId: id, taskId: id }, NOW);
      submit(center, dispatcher, { taskId: id, changedFiles: [] }, NOW);
    }
    accept(center, scheduler, { taskId: done }, NOW);
    cancel(center, scheduler, { taskId: cancelled, reason: '不做了' }, NOW);
    const result = accept(center, scheduler, { taskId: parent, note: '主会话自己收' }, NOW);
    expect(result.ok).toBe(false);
    expect(result.error).toBe(`还有 2 件下级没做完：${submitted}、${open}`);
    expect(center.tasks.get(parent)?.status).toBe('open');
  });

  it('下级通过了但改动还没并回去：上级验收被拦，说清在等哪件；并回后才收', () => {
    const center = createCenter();
    const parent = publish(
      center,
      scheduler,
      { title: '分组', container: true, moreRounds: true },
      NOW,
    ).task!.id;
    const child = published(center, { parentId: parent, writeScope: ['a'] });
    claimFor(center, 'feng');
    attachWorktree(center, dispatcher, { taskId: child, worktreePath: 'D:/副本/t1' }, NOW);
    submit(center, dispatcher, { taskId: child, changedFiles: ['a/x.ts'] }, NOW);
    accept(center, scheduler, { taskId: child }, NOW);
    expect(center.tasks.get(child)?.merge?.status).toBe('pending');
    // 下级通过了但改动还没并回：上级不能验收，说清在等哪件并回。
    const blocked = accept(center, scheduler, { taskId: parent, note: '主会话自己收' }, NOW);
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toContain(child);
    expect(blocked.error).toContain('并回');
    expect(center.tasks.get(parent)?.status).toBe('open');
    // 并回后能验收。
    mergeDone(center, dispatcher, { taskId: child, ok: true }, NOW + 1);
    const ok = accept(center, scheduler, { taskId: parent, note: '下级都结了' }, NOW + 2);
    expect(ok.error).toBe('');
    expect(center.tasks.get(parent)?.status).toBe('accepted');
  });

  it('自做打勾：note 没提交号没文件位置退回，写清改法；带提交号放行', () => {
    const center = createCenter();
    const id = published(center);
    const bad = accept(center, scheduler, { taskId: id, note: '已经做完了' }, NOW);
    expect(bad.error).toBe(
      '自做打勾要在 note 写提交号或文件位置，例：提交 6b6c197 / plugins/x.mjs',
    );
    expect(center.tasks.get(id)?.status).toBe('open');
    expect(accept(center, scheduler, { taskId: id, note: '提交 abc1234' }, NOW).error).toBe('');
    expect(center.tasks.get(id)?.status).toBe('accepted');
  });

  it('标成等本人的件：发布和改都自动加前缀，已有前缀不重复', () => {
    const center = createCenter();
    const publishedResult = publish(center, scheduler, leaf({ taskType: '等本人' }), NOW);
    expect(publishedResult.error).toBe('');
    expect(publishedResult.task?.title).toBe('等本人：改登录页');
    const id = publishedResult.task!.id;
    const changed = edit(
      center,
      scheduler,
      { taskId: id, changes: { title: '等本人：改登录页，再补个前缀' }, note: '改标题' },
      NOW,
    );
    expect(changed.error).toBe('');
    expect(changed.task?.title).toBe('等本人：改登录页，再补个前缀');
    const already = published(center, { taskType: '等本人', title: '等本人：已有前缀' });
    expect(center.tasks.get(already)?.title).toBe('等本人：已有前缀');
    const halfWidth = published(center, { taskType: '等本人', title: '等本人:半角冒号' });
    expect(center.tasks.get(halfWidth)?.title).toBe('等本人:半角冒号');
    expect(center.tasks.get(halfWidth)?.taskType).toBe('等本人');
  });
  it('分组下级都结了：带 note 验收照旧通过', () => {
    const center = createCenter();
    const parent = publish(
      center,
      scheduler,
      { title: '分组', container: true, moreRounds: true },
      NOW,
    ).task!.id;
    const done = published(center, { parentId: parent, writeScope: ['a'] });
    const cancelled = published(center, { parentId: parent, writeScope: ['b'] });
    claim(center, dispatcher, { memberId: 'feng', sessionId: done, taskId: done }, NOW);
    submit(center, dispatcher, { taskId: done, changedFiles: [] }, NOW);
    accept(center, scheduler, { taskId: done }, NOW);
    cancel(center, scheduler, { taskId: cancelled, reason: '不做了' }, NOW);
    expect(center.tasks.get(parent)?.status).toBe('open');
    const result = accept(center, scheduler, { taskId: parent, note: '下级都结了' }, NOW);
    expect(result.error).toBe('');
    expect(center.tasks.get(parent)?.status).toBe('accepted');
  });

  it('没有下级的任务照旧验收', () => {
    const center = createCenter();
    const id = published(center);
    claimFor(center, 'feng');
    submit(center, dispatcher, { taskId: id, changedFiles: [] }, NOW);
    const result = accept(center, scheduler, { taskId: id }, NOW);
    expect(result.error).toBe('');
    expect(center.tasks.get(id)?.status).toBe('accepted');
  });

  it('主会话自己接：标在做写明是谁，成员领不到它和撞范围的；报进展续上，做完打勾，做不下去放回', () => {
    const center = createCenter();
    setPaused(center, user, true, NOW);
    const mine = published(center, { writeScope: ['src'] });
    const clash = published(center, { writeScope: ['src/a'] });
    const claude = { taskId: mine, who: 'Claude 主会话' };
    expect(startBySelf(center, scheduler, claude, NOW).error).toBe('');
    expect(center.tasks.get(mine)?.claim).toMatchObject({
      memberId: 'Claude 主会话',
      bySelf: true,
    });
    const agy = { taskId: clash, who: 'Antigravity' };
    expect(startBySelf(center, scheduler, agy, NOW).error).toContain('Claude 主会话');
    setPaused(center, user, false, NOW);
    expect(claimFor(center, 'feng').error).toBe('没有能领的');
    const wrong = { taskId: mine, who: 'Antigravity' };
    expect(startBySelf(center, scheduler, wrong, NOW).error).toContain('不是 Antigravity');
    const later = NOW + SELF_LEASE_MS - 10;
    startBySelf(center, scheduler, { ...claude, note: '改完一半' }, later);
    expect(sweep(center, NOW + SELF_LEASE_MS + 1).changed).toEqual([]);
    expect(accept(center, scheduler, { taskId: mine }, NOW).error).toContain(
      '自做打勾要在 note 写提交号或文件位置',
    );
    expect(accept(center, scheduler, { taskId: mine, note: '提交 abc1234' }, NOW).error).toBe('');

    expect(startBySelf(center, scheduler, agy, NOW).error).toBe('');
    expect(reassign(center, scheduler, { taskId: clash }, NOW).error).toBe('');
    expect(center.tasks.get(clash)).toMatchObject({ status: 'open', claim: null });
    expect(startBySelf(center, dispatcher, agy, NOW).error).not.toBe('');
  });

  it('「做到哪」：主会话接活带说明、报还在做带说明都更新，打勾后还留着', () => {
    const center = createCenter();
    const id = published(center);
    expect(center.tasks.get(id)?.progress).toBeNull();
    const self = { taskId: id, who: 'Claude 主会话' };
    startBySelf(center, scheduler, { ...self, note: '先读代码' }, NOW);
    expect(center.tasks.get(id)?.progress).toEqual({
      text: '先读代码',
      at: NOW,
      by: 'Claude 主会话',
    });
    expect(renew(center, dispatcher, { taskId: id }, NOW + 5).error).toBe('');
    expect(center.tasks.get(id)?.progress?.text).toBe('先读代码');
    expect(renew(center, dispatcher, { taskId: id, note: '改了一半' }, NOW + 10).error).toBe('');
    expect(center.tasks.get(id)?.progress).toEqual({
      text: '改了一半',
      at: NOW + 10,
      by: 'Claude 主会话',
    });
    expect(accept(center, scheduler, { taskId: id, note: '提交 abc1234' }, NOW + 20).error).toBe(
      '',
    );
    expect(center.tasks.get(id)?.progress?.text).toBe('改了一半');
  });

  it('报进展写进动静：带 note 发一条 progress 事件', () => {
    const center = createCenter();
    const id = published(center);
    claimFor(center, 'feng', 'feng-s1');
    const result = renew(
      center,
      { role: 'executor', memberId: 'feng', sessionId: 'feng-s1' },
      { taskId: id, note: '改了一半' },
      NOW + 10,
    );
    expect(result.error).toBe('');
    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({
      taskId: id,
      kind: 'progress',
      text: 'feng：改了一半',
      at: NOW + 10,
    });
    expect(result.events[0]?.actor).toContain('feng');
  });

  it('报进展写进动静：同样的 note 再报不发事件', () => {
    const center = createCenter();
    const id = published(center);
    claimFor(center, 'feng', 'feng-s1');
    const executor = { role: 'executor', memberId: 'feng', sessionId: 'feng-s1' } as const;
    expect(renew(center, executor, { taskId: id, note: '改了一半' }, NOW + 10).events).toHaveLength(
      1,
    );
    const again = renew(center, executor, { taskId: id, note: '改了一半' }, NOW + 20);
    expect(again.error).toBe('');
    expect(again.events).toHaveLength(0);
    expect(center.tasks.get(id)?.claim?.leaseUntil).toBe(NOW + 20 + LEASE_MS);
  });

  it('报进展写进动静：不带 note 不发事件', () => {
    const center = createCenter();
    const id = published(center);
    claimFor(center, 'feng', 'feng-s1');
    const result = renew(
      center,
      { role: 'executor', memberId: 'feng', sessionId: 'feng-s1' },
      { taskId: id },
      NOW + 10,
    );
    expect(result.error).toBe('');
    expect(result.events).toHaveLength(0);
  });

  it('需求改了：按旧版本交的当场退回；补派的新会话照新版一次交成', () => {
    const center = createCenter();
    const id = published(center);
    claimFor(center, 'feng');
    edit(
      center,
      scheduler,
      { taskId: id, changes: { verify: '再加端到端' }, note: '用户要求加端到端' },
      NOW,
    );
    const stale = submit(center, dispatcher, { taskId: id, changedFiles: ['src/login/a.ts'] }, NOW);
    expect(stale).toMatchObject({ ok: false, returned: true });
    expect(stale.error).toContain('用户要求加端到端');
    expect(center.tasks.get(id)?.status).toBe('claimed');
    expect(
      submit(center, dispatcher, { taskId: id, changedFiles: ['src/login/a.ts'] }, NOW).ok,
    ).toBe(true);

    const fresh = createCenter();
    const freshId = published(fresh);
    const oldSession = { taskId: freshId, who: '主助手', sessionId: 's-old' };
    expect(startBySelf(fresh, scheduler, oldSession, NOW).error).toBe('');
    edit(
      fresh,
      scheduler,
      { taskId: freshId, changes: { verify: '再加端到端' }, note: '用户要求加端到端' },
      NOW,
    );
    const restarted = startBySelf(fresh, scheduler, { ...oldSession, sessionId: 's-new' }, NOW + 5);
    expect(restarted.error).toBe('');
    expect(restarted.events.map((item) => item.kind)).toContain('claimed');
    expect(fresh.tasks.get(freshId)?.claim).toMatchObject({
      sessionId: 's-new',
      claimEpoch: 2,
      version: 2,
      claimedAt: NOW + 5,
      leaseUntil: NOW + 5 + SELF_LEASE_MS,
    });
    expect(
      submit(fresh, dispatcher, { taskId: freshId, changedFiles: ['src/login/a.ts'] }, NOW + 10).ok,
    ).toBe(true);
  });

  it('同一会话再 startBySelf 只续租：不刷新 claim.version、不升 claimEpoch', () => {
    const center = createCenter();
    const id = published(center);
    const self = { taskId: id, who: '主助手', sessionId: 's-same' };
    expect(startBySelf(center, scheduler, self, NOW).error).toBe('');
    const before = center.tasks.get(id)?.claim;
    edit(
      center,
      scheduler,
      { taskId: id, changes: { verify: '再加端到端' }, note: '用户要求加端到端' },
      NOW + 1,
    );
    const result = startBySelf(center, scheduler, { ...self, note: '照新版接着做' }, NOW + 5);
    expect(result.error).toBe('');
    expect(result.events.map((item) => item.kind)).not.toContain('claimed');
    expect(center.tasks.get(id)?.claim).toMatchObject({
      sessionId: 's-same',
      claimEpoch: before?.claimEpoch,
      version: before?.version,
      leaseUntil: NOW + 5 + SELF_LEASE_MS,
    });
    expect(center.tasks.get(id)?.version).toBe(2);
  });

  it('新会话刷新后，旧会话迟到的交回被 claimEpoch 挡住', () => {
    const center = createCenter();
    const id = published(center);
    const self = { taskId: id, who: '主助手', sessionId: 's-old' };
    startBySelf(center, scheduler, self, NOW);
    const oldEpoch = center.tasks.get(id)?.claimEpoch;
    edit(
      center,
      scheduler,
      { taskId: id, changes: { verify: '再加端到端' }, note: '用户要求加端到端' },
      NOW + 1,
    );
    startBySelf(center, scheduler, { ...self, sessionId: 's-new' }, NOW + 5);
    expect(center.tasks.get(id)?.claimEpoch).toBe((oldEpoch ?? 0) + 1);
    const stale = submit(
      center,
      dispatcher,
      { taskId: id, changedFiles: [], claimEpoch: oldEpoch },
      NOW + 10,
    );
    expect(stale.ok).toBe(false);
    expect(stale.error).toContain('代际号');
    expect(center.tasks.get(id)?.status).toBe('claimed');
  });

  it('已经交了再改需求：退回原人原会话照新版本补做', () => {
    const center = createCenter();
    const id = published(center);
    claimFor(center, 'feng', 's9');
    submit(center, dispatcher, { taskId: id, changedFiles: [] }, NOW);
    const result = edit(
      center,
      scheduler,
      { taskId: id, changes: { goal: '还要记住登录状态' }, note: '补上记住登录状态' },
      NOW,
    );
    expect(result.events.map((item) => item.kind)).toContain('returned_stale');
    expect(center.tasks.get(id)).toMatchObject({
      status: 'claimed',
      claim: { sessionId: 's9', version: 2 },
    });
  });

  it('改了写范围以外的文件当场退回；只读的活改了文件也退回', () => {
    const center = createCenter();
    const id = published(center);
    claimFor(center, 'feng');
    const outside = submit(
      center,
      dispatcher,
      { taskId: id, changedFiles: ['src/login/a.ts', 'package.json'] },
      NOW,
    );
    expect(outside.returned).toBe(true);
    expect(outside.error).toContain('package.json');
    const readOnly = published(center, { writeScope: [], readOnly: true });
    claimFor(center, 'marvis');
    expect(
      submit(
        center,
        dispatcher,
        { taskId: readOnly, changedFiles: ['x.md'], sessionFiles: ['x.md'] },
        NOW,
      ).error,
    ).toContain('只读');
  });

  it('只读件没带提交号和会话清单：整仓未提交的改动不算它改的，照收', () => {
    const center = createCenter();
    const id = published(center, { writeScope: [], readOnly: true });
    claimFor(center, 'antigravity');
    const others = ['风/数据/我的/notes.md', 'plugins/groups/server/index.mjs'];
    const result = submit(
      center,
      dispatcher,
      {
        taskId: id,
        changedFiles: others,
        diffs: { [others[0]!]: '别的进程写的' },
        artifacts: [{ path: others[0], absolutePath: 'D:/仓库/风/数据/我的/notes.md' }],
      },
      NOW,
    );
    expect(result.ok).toBe(true);
    expect(result.error).toBe('');
    expect(center.tasks.get(id)?.status).toBe('submitted');
    expect(center.tasks.get(id)?.submission?.changedFiles).toEqual([]);
    expect(center.tasks.get(id)?.submission?.diffs).toEqual({});
    expect(center.tasks.get(id)?.submission?.artifacts).toEqual([]);
  });

  it('只读件带会话清单：只拿本会话写过的文件判越界，不牵连别人的', () => {
    const center = createCenter();
    const id = published(center, { writeScope: [], readOnly: true });
    claimFor(center, 'antigravity');
    const result = submit(
      center,
      dispatcher,
      {
        taskId: id,
        changedFiles: ['x.md', '风/数据/我的/notes.md'],
        sessionFiles: ['x.md'],
      },
      NOW,
    );
    expect(result.returned).toBe(true);
    expect(result.error).toContain('只读');
    expect(result.error).toContain('x.md');
    expect(result.error).not.toContain('notes.md');
  });

  it('只读件会话清单和改动清单斜杠写法不同也认：同一个文件照样判越界', () => {
    const center = createCenter();
    const id = published(center, { writeScope: [], readOnly: true });
    claimFor(center, 'antigravity');
    const result = submit(
      center,
      dispatcher,
      {
        taskId: id,
        changedFiles: ['src/login/打印.md'],
        sessionFiles: ['src\\login\\打印.md'],
      },
      NOW,
    );
    expect(result.returned).toBe(true);
    expect(result.error).toContain('src/login/打印.md');
  });

  it('交了自动留下程序核过的产物、位置和差异；产物越界或位置不符当场退回', () => {
    const center = createCenter();
    const id = published(center);
    claimFor(center, 'feng');
    attachWorktree(
      center,
      dispatcher,
      {
        taskId: id,
        memberId: 'feng',
        sessionId: 'feng-s1',
        worktreePath: 'D:/副本/t1',
        baseCommit: 'base',
      },
      NOW,
    );
    const result = submit(
      center,
      dispatcher,
      {
        taskId: id,
        changedFiles: ['src/login/a.ts', 'src/login/交付.md'],
        artifacts: [
          {
            path: 'src/login/交付.md',
            absolutePath: 'D:/副本/t1/src/login/交付.md',
            type: '文档',
            description: '程序从工作目录收集的新文档',
          },
        ],
        diffs: { 'src/login/a.ts': '@@ -1 +1 @@\n-old\n+new' },
      },
      NOW,
    );
    expect(result.ok).toBe(true);
    expect(center.tasks.get(id)?.submission).toMatchObject({
      changedFiles: ['src/login/a.ts', 'src/login/交付.md'],
      artifacts: [{ path: 'src/login/交付.md', absolutePath: 'D:/副本/t1/src/login/交付.md' }],
      diffs: { 'src/login/a.ts': '@@ -1 +1 @@\n-old\n+new' },
    });

    const outside = published(center, { writeScope: ['docs/说明.md'] });
    claimFor(center, 'marvis');
    const rejected = submit(
      center,
      dispatcher,
      {
        taskId: outside,
        changedFiles: ['src/login/交付.md'],
        artifacts: [
          {
            path: 'src/login/交付.md',
            absolutePath: 'D:/仓库/src/login/交付.md',
            type: '文档',
            description: '新文档',
          },
        ],
      },
      NOW,
    );
    expect(rejected.returned).toBe(true);
    expect(rejected.error).toContain('写范围');

    const wrongLocation = published(center, { writeScope: ['src/other'] });
    claimFor(center, 'feng');
    const wrong = submit(
      center,
      dispatcher,
      {
        taskId: wrongLocation,
        changedFiles: ['src/other/a.md'],
        artifacts: [
          {
            path: 'src/other/a.md',
            absolutePath: 'D:/别处/a.md',
            type: '文档',
            description: '新文档',
          },
        ],
      },
      NOW,
    );
    expect(wrong.returned).toBe(true);
    expect(wrong.error).toContain('位置和工作目录不一致');
  });

  it('验收不过退回原人原会话，附检查输出；两次不过等调度换人或拆细', () => {
    const center = createCenter();
    const id = published(center);
    claimFor(center, 'feng', 's1');
    submit(center, dispatcher, { taskId: id, changedFiles: [] }, NOW);
    reject(center, scheduler, { taskId: id, reason: '单测没过', output: 'FAIL a.test.ts' }, NOW);
    expect(center.tasks.get(id)).toMatchObject({
      status: 'claimed',
      claim: { sessionId: 's1' },
      attempt: 1,
    });
    expect(taskCard(center.tasks.get(id)!)).toContain('FAIL a.test.ts');
    submit(center, dispatcher, { taskId: id, changedFiles: [] }, NOW);
    reject(center, scheduler, { taskId: id, reason: '还是没过' }, NOW);
    expect(center.tasks.get(id)).toMatchObject({ status: 'replan', claim: null, attempt: 2 });
    reassign(center, scheduler, { taskId: id, memberId: 'marvis' }, NOW);
    expect(center.tasks.get(id)).toMatchObject({
      status: 'open',
      pinnedMember: 'marvis',
      attempt: 0,
    });
  });

  it('分组标了还有下一轮：下级全通过也不收，还能接着往下派，改回 false 才当场收', () => {
    const center = createCenter();
    const parent = published(center, { container: true, moreRounds: true });
    expect(center.tasks.get(parent)?.moreRounds).toBe(true);
    const a = published(center, { parentId: parent, writeScope: ['a'] });
    const b = published(center, { parentId: parent, writeScope: ['b'] });
    for (const id of [a, b]) {
      claim(center, dispatcher, { memberId: 'feng', sessionId: id, taskId: id }, NOW);
      submit(center, dispatcher, { taskId: id, changedFiles: [] }, NOW);
    }
    accept(center, scheduler, { taskId: a }, NOW);
    const last = accept(center, scheduler, { taskId: b }, NOW);
    expect(center.tasks.get(parent)?.status).toBe('open');
    expect(last.changed).not.toContain(parent);
    // 下一轮还能往这个分组下面发布。
    const c = published(center, { parentId: parent, writeScope: ['c'] });
    expect(center.tasks.get(c)?.parentId).toBe(parent);
    claim(center, dispatcher, { memberId: 'feng', sessionId: c, taskId: c }, NOW);
    submit(center, dispatcher, { taskId: c, changedFiles: [] }, NOW);
    accept(center, scheduler, { taskId: c }, NOW);
    expect(center.tasks.get(parent)?.status).toBe('open');
    // 最后一轮做完，调度把标改回 false：当场收掉，事件和自动通过一样。
    const edited = edit(
      center,
      scheduler,
      { taskId: parent, changes: { moreRounds: false }, note: '最后一轮做完了' },
      NOW,
    );
    expect(edited.error).toBe('');
    expect(center.tasks.get(parent)?.status).toBe('accepted');
    expect(edited.changed).toContain(parent);
    expect(edited.events).toContainEqual(
      expect.objectContaining({ taskId: parent, kind: 'accepted', text: '下级都通过了，跟着通过' }),
    );
    expect(viewCenter(center, NOW).tasks.find((task) => task.id === parent)?.moreRounds).toBe(
      false,
    );
  });

  it('moreRounds 默认 false，旧存档读出来也是 false，edit 能设 true', () => {
    const center = createCenter();
    const id = published(center);
    expect(center.tasks.get(id)?.moreRounds).toBe(false);
    const loaded = createCenter(snapshotOf(center));
    expect(loaded.tasks.get(id)?.moreRounds).toBe(false);
    expect(
      edit(
        center,
        scheduler,
        { taskId: id, changes: { moreRounds: true }, note: '先记着还有下一轮' },
        NOW,
      ).error,
    ).toBe('');
    expect(center.tasks.get(id)?.moreRounds).toBe(true);
  });

  it('下级都通过了，上级跟着通过', () => {
    const center = createCenter();
    const parent = published(center, { container: true });
    const a = published(center, { parentId: parent, writeScope: ['a'] });
    const b = published(center, { parentId: parent, writeScope: ['b'] });
    for (const id of [a, b]) {
      claim(center, dispatcher, { memberId: 'feng', sessionId: id, taskId: id }, NOW);
      submit(center, dispatcher, { taskId: id, changedFiles: [] }, NOW);
    }
    accept(center, scheduler, { taskId: a }, NOW);
    expect(center.tasks.get(parent)?.status).toBe('open');
    const last = accept(center, scheduler, { taskId: b }, NOW);
    expect(last.changed).toContain(parent);
    expect(center.tasks.get(parent)?.status).toBe('accepted');
  });

  it('卡住交回调度，调度改写后放回队里', () => {
    const center = createCenter();
    const id = published(center);
    claimFor(center, 'feng');
    expect(stuck(center, dispatcher, { taskId: id, reason: '' }, NOW).error).toContain('卡在哪');
    stuck(center, dispatcher, { taskId: id, reason: '找不到 Button.tsx' }, NOW);
    expect(center.tasks.get(id)).toMatchObject({ status: 'stuck', claim: null });
    edit(
      center,
      scheduler,
      { taskId: id, changes: { steps: ['改 src/login/LoginButton.tsx'] }, note: '补了文件位置' },
      NOW,
    );
    expect(center.tasks.get(id)?.status).toBe('open');
  });

  it('领和交只由派活做；辅助蜂群只能动自己领的那件', () => {
    const center = createCenter();
    const id = published(center);
    const executor = { role: 'executor', memberId: 'feng' } as const;
    expect(claim(center, executor, { memberId: 'feng' }, NOW).ok).toBe(false);
    claimFor(center, 'feng');
    expect(submit(center, executor, { taskId: id }, NOW).ok).toBe(false);
    const result = stuck(
      center,
      { role: 'executor', memberId: 'marvis' },
      { taskId: id, reason: '看不懂' },
      NOW,
    );
    expect(result.error).toContain('是 feng 领的');
  });
});

describe('任务中心：断线、失败、调度不在', () => {
  it('到点没续租只报警、不释放写范围；上级放回后撞范围的那件才能领', () => {
    const center = createCenter();
    const first = published(center, { writeScope: ['src'] });
    const second = published(center, { writeScope: ['src/a'] });
    claimFor(center, 'feng', 's1');
    expect(sweep(center, NOW + LEASE_MS - 1).changed).toEqual([]);
    const result = sweep(center, NOW + LEASE_MS + 1);
    expect(result.changed).toEqual([first]);
    expect(result.events.map((item) => item.kind)).toEqual(['watch_alert']);
    expect(center.tasks.get(first)).toMatchObject({ status: 'claimed', lastMemberId: 'feng' });
    expect(center.tasks.get(first)?.claim?.watchAlert?.kind).toBe('lease_expired');
    expect(
      claim(center, dispatcher, { memberId: 'marvis', sessionId: 'm1' }, NOW + LEASE_MS + 2).ok,
    ).toBe(false);
    expect(reassign(center, scheduler, { taskId: first }, NOW + LEASE_MS + 3).ok).toBe(true);
    expect(
      claim(center, dispatcher, { memberId: 'marvis', sessionId: 'm1' }, NOW + LEASE_MS + 4).task
        ?.id,
    ).toBe(second);
  });

  it('会话失败放回队里换人；没登录、额度用完的不再派给同一个人；失败满三次等重排', () => {
    const center = createCenter();
    const id = published(center);
    claimFor(center, 'feng', 's1');
    sessionFailed(center, dispatcher, { taskId: id, kind: 'quota', message: '额度用完' }, NOW);
    expect(center.tasks.get(id)?.status).toBe('open');
    expect(claimFor(center, 'feng', 's2').empty).toBe(true);
    claimFor(center, 'marvis', 'm1');
    sessionFailed(center, dispatcher, { taskId: id, kind: 'crashed' }, NOW);
    claimFor(center, 'marvis', 'm2');
    const third = sessionFailed(center, dispatcher, { taskId: id, kind: 'crashed' }, NOW);
    expect(third.events[0]?.kind).toBe('replan');
    expect(center.tasks.get(id)?.status).toBe('replan');
  });

  it('调度太久没动静界面标「调度不在」；在做的照做', () => {
    const center = createCenter();
    published(center);
    claimFor(center, 'feng');
    expect(viewCenter(center, NOW).schedulerAway).toBe(false);
    expect(viewCenter(center, NOW + SCHEDULER_AWAY_MS + 1).schedulerAway).toBe(true);
    expect(viewCenter(center, NOW + SCHEDULER_AWAY_MS + 1).counts.claimed).toBe(1);
  });

  it('通过后要并回去：并完之前排在后面的不开工；没并成的标出来，再验收一次就再并', () => {
    const center = createCenter();
    const first = published(center);
    const second = published(center, { writeScope: ['docs/说明.md'], dependsOn: [first] });
    claimFor(center, 'feng');
    attachWorktree(center, dispatcher, { taskId: first, worktreePath: 'D:/副本/t1' }, NOW);
    submit(center, dispatcher, { taskId: first, changedFiles: ['src/login/a.ts'] }, NOW);
    accept(center, scheduler, { taskId: first }, NOW);
    expect(center.tasks.get(first)?.merge?.status).toBe('pending');
    expect(viewCenter(center, NOW).tasks.find((task) => task.id === second)?.blocked).toContain(
      '并回去',
    );
    expect(mergeDone(center, scheduler, { taskId: first, ok: true }, NOW).ok).toBe(false);
    mergeDone(center, dispatcher, { taskId: first, ok: false, error: '冲突 src/login/a.ts' }, NOW);
    expect(center.tasks.get(first)?.merge).toMatchObject({
      status: 'blocked',
      error: '冲突 src/login/a.ts',
    });
    expect(claimFor(center, 'marvis', 'm1').empty).toBe(true);
    // 冲突解决后再验收一次：再并一次，并成了后面那件才能领。
    expect(accept(center, scheduler, { taskId: first }, NOW).events[0]?.kind).toBe('merge_retry');
    mergeDone(center, dispatcher, { taskId: first, ok: true }, NOW);
    expect(claimFor(center, 'marvis', 'm1').task?.id).toBe(second);
  });

  it('验收过的再点验收：在并的说在并，并完的说已经通过；前面取消了的写明等主助手改依赖', () => {
    const center = createCenter();
    const first = published(center);
    const second = published(center, { writeScope: ['docs/说明.md'], dependsOn: [first] });
    claimFor(center, 'feng');
    attachWorktree(center, dispatcher, { taskId: first, worktreePath: 'D:/副本/t1' }, NOW);
    submit(center, dispatcher, { taskId: first, changedFiles: ['src/login/a.ts'] }, NOW);
    accept(center, scheduler, { taskId: first }, NOW);
    expect(accept(center, scheduler, { taskId: first }, NOW).error).toBe(
      '这件正在把改动并回去，等结果',
    );
    mergeDone(center, dispatcher, { taskId: first, ok: true }, NOW);
    expect(accept(center, scheduler, { taskId: first }, NOW).error).toBe('这件已经验收通过了');
    const third = published(center, { writeScope: ['lib'] });
    const fourth = published(center, { writeScope: ['etc'], dependsOn: [third] });
    cancel(center, scheduler, { taskId: third, reason: '不要了' }, NOW);
    expect(viewCenter(center, NOW).tasks.find((task) => task.id === fourth)?.blocked).toContain(
      '取消了',
    );
    expect(viewCenter(center, NOW).tasks.find((task) => task.id === second)?.blocked).toBe('');
  });

  it('只读的、没有工作副本的通过了不用并', () => {
    const center = createCenter();
    const id = published(center, { writeScope: [], readOnly: true });
    claimFor(center, 'feng');
    submit(center, dispatcher, { taskId: id, changedFiles: [] }, NOW);
    accept(center, scheduler, { taskId: id }, NOW);
    expect(center.tasks.get(id)?.merge).toBeNull();
  });

  it('会话不在了放回队里不算谁失败；退回次数照留', () => {
    const center = createCenter();
    const id = published(center);
    claimFor(center, 'feng');
    submit(center, dispatcher, { taskId: id, changedFiles: ['src/login/a.ts'] }, NOW);
    reject(center, scheduler, { taskId: id, reason: '单测没过' }, NOW);
    const result = requeue(center, dispatcher, { taskId: id, reason: '应用重启过' }, NOW);
    expect(result.events[0]?.kind).toBe('requeued');
    expect(center.tasks.get(id)).toMatchObject({ status: 'open', attempt: 1, failures: [] });
    expect(taskCard(center.tasks.get(id)!)).toContain('上次没过：单测没过');
    expect(requeue(center, scheduler, { taskId: id }, NOW).ok).toBe(false);
  });

  it('辅助蜂群按会话找手上那件，看任务卡不用写编号；别的会话的动不了', () => {
    const center = createCenter();
    const id = published(center);
    claim(center, dispatcher, { memberId: 'feng', sessionId: 's1' }, NOW);
    const mine = { role: 'executor', memberId: 'feng', sessionId: 's1' } as const;
    expect(current(center, mine, {}).task?.id).toBe(id);
    expect(current(center, { ...mine, sessionId: 's2' }, {}).error).toBe('你手上没有在做的任务');
    expect(
      stuck(center, { ...mine, sessionId: 's2' }, { taskId: id, reason: '看不懂' }, NOW).error,
    ).toBe('这件是别的会话在做，不是你这个会话');
    expect(stuck(center, mine, { reason: '看不懂' }, NOW).ok).toBe(true);
  });

  it('主助手点名换给谁，他在这件上的失败记录清掉，能再派给他', () => {
    const center = createCenter();
    const id = published(center);
    claimFor(center, 'feng');
    sessionFailed(
      center,
      dispatcher,
      { taskId: id, kind: 'not_logged_in', message: '没登录' },
      NOW,
    );
    expect(claimFor(center, 'feng', 's2').ok).toBe(false);
    reassign(center, scheduler, { taskId: id, memberId: 'feng' }, NOW);
    expect(center.tasks.get(id)?.failures).toEqual([]);
    expect(claimFor(center, 'feng', 's2').task?.id).toBe(id);
  });

  it('存档里读不出来的编号不再用，序号丢了也不撞号', () => {
    const center = createCenter({ tasks: [], reservedIds: ['t1', 't7'] });
    expect(published(center)).toBe('t8');
    const again = createCenter({ seq: 0, tasks: [{ ...center.tasks.get('t8')! }] });
    expect(published(again)).toBe('t9');
  });

  it('存盘再读回来一模一样', () => {
    const center = createCenter();
    published(center);
    claimFor(center, 'feng');
    const again = createCenter(JSON.parse(JSON.stringify(snapshotOf(center))) as CenterSnapshot);
    expect(viewCenter(again, NOW)).toEqual(viewCenter(center, NOW));
  });
});

describe('任务中心：报平安和进程退出判存活', () => {
  const executor = { role: 'executor', memberId: 'feng', sessionId: 'feng-s1' } as const;

  it('报平安记下心跳字段并续租，执行者和派活都能报', () => {
    const center = createCenter();
    const id = published(center);
    claimFor(center, 'feng', 'feng-s1');
    const result = heartbeat(
      center,
      executor,
      {
        taskId: id,
        doing: '跑长命令',
        doingSince: NOW - 60_000,
        doingTimeoutMs: 2 * 60_000,
        pid: 4321,
      },
      NOW + 10,
    );
    expect(result.error).toBe('');
    expect(result.events).toEqual([]);
    expect(center.tasks.get(id)?.claim).toMatchObject({
      heartbeatAt: NOW + 10,
      leaseUntil: NOW + 10 + LEASE_MS,
      doing: '跑长命令',
      doingSince: NOW - 60_000,
      doingTimeoutMs: 2 * 60_000,
      pid: 4321,
    });
    expect(heartbeat(center, dispatcher, { taskId: id }, NOW + 20).error).toBe('');
    expect(center.tasks.get(id)?.claim?.heartbeatAt).toBe(NOW + 20);
    expect(center.tasks.get(id)?.claim?.leaseUntil).toBe(NOW + 20 + LEASE_MS);
    // 报平安只刷心跳和租期：真动静还停在领活那一刻（lastRealAt 还没写进 center.d.mts，先收窄类型）。
    expect((center.tasks.get(id)?.claim as { lastRealAt?: number } | undefined)?.lastRealAt).toBe(
      NOW,
    );
  });

  it('工具跑完报空 doing：长命令的窗口当场收掉，activity 把真动静刷到这一刻', () => {
    const center = createCenter();
    const id = published(center);
    claimFor(center, 'feng', 'feng-s1');
    expect(
      heartbeat(
        center,
        executor,
        { taskId: id, doing: 'bash 等深度研究', doingSince: NOW, doingTimeoutMs: 20 * 60_000 },
        NOW,
      ).error,
    ).toBe('');
    expect(
      heartbeat(center, executor, { taskId: id, doing: '', activity: true }, NOW + 60_000).error,
    ).toBe('');
    const claim = center.tasks.get(id)?.claim as
      | { doing?: string; doingSince?: number; doingTimeoutMs?: number; lastRealAt?: number }
      | undefined;
    // 那一步做完了：doing、起点、时限一起清掉，不再挂着 20 分钟的窗口。
    expect(claim?.doing).toBeUndefined();
    expect(claim?.doingSince).toBeUndefined();
    expect(claim?.doingTimeoutMs).toBeUndefined();
    // 跑完算真动静：看门狗的 5 分钟从这一刻重新算。
    expect(claim?.lastRealAt).toBe(NOW + 60_000);
  });

  it('进程退出还在做就标失联放开文件，记下原因和最后几行；已交的不动', () => {
    const center = createCenter();
    const first = published(center, { writeScope: ['src'] });
    const second = published(center, { writeScope: ['src/a'] });
    claimFor(center, 'feng', 's1');
    const result = processExited(
      center,
      dispatcher,
      { taskId: first, reason: '窗口被关', tail: '行'.repeat(EXIT_TAIL_LIMIT + 20) },
      NOW + 5,
    );
    expect(result.error).toBe('');
    expect(result.changed).toEqual([first]);
    expect(center.tasks.get(first)).toMatchObject({
      status: 'lost',
      lastMemberId: 'feng',
      claim: null,
    });
    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({ taskId: first, kind: 'process_exited' });
    expect(result.events[0]?.text).toContain('会话进程退出：窗口被关');
    expect(result.events[0]?.text).toContain('行'.repeat(EXIT_TAIL_LIMIT));
    expect(result.events[0]?.text).not.toContain('行'.repeat(EXIT_TAIL_LIMIT + 1));
    expect(
      claim(center, dispatcher, { memberId: 'marvis', sessionId: 'm1' }, NOW + 6).task?.id,
    ).toBe(second);

    const third = published(center, { writeScope: ['docs/说明.md'] });
    claimFor(center, 'feng', 's3');
    expect(submit(center, dispatcher, { taskId: third, changedFiles: [] }, NOW + 7).ok).toBe(true);
    const after = processExited(
      center,
      dispatcher,
      { taskId: third, reason: '崩了', tail: '日志' },
      NOW + 8,
    );
    expect(after).toMatchObject({ ok: true, events: [], changed: [] });
    expect(center.tasks.get(third)?.status).toBe('submitted');
  });

  it('90 秒没报平安标疑似卡死、只记一次；再报平安就清掉', () => {
    const center = createCenter();
    const id = published(center);
    claimFor(center, 'feng', 'feng-s1');
    expect(heartbeat(center, executor, { taskId: id }, NOW).error).toBe('');
    expect(sweep(center, NOW + HUNG_AFTER_MS).changed).toEqual([]);
    const first = sweep(center, NOW + HUNG_AFTER_MS + 1);
    expect(first.changed).toEqual([id]);
    expect(first.events.map((item) => item.kind)).toEqual(['watch_alert']);
    expect(first.events[0]?.text).toBe('90 秒没报平安，疑似卡死');
    expect(first.events[0]).toMatchObject({ requiresSupervisor: true, autoKilled: false });
    expect(center.tasks.get(id)?.status).toBe('claimed');
    expect(center.tasks.get(id)?.claim).toMatchObject({ hung: true });
    expect(sweep(center, NOW + HUNG_AFTER_MS + 2).events).toEqual([]);

    expect(heartbeat(center, executor, { taskId: id }, NOW + HUNG_AFTER_MS + 3).error).toBe('');
    expect(center.tasks.get(id)?.claim?.hung).toBe(false);
    const again = sweep(center, NOW + HUNG_AFTER_MS + 1 + WATCH_ALERT_REPEAT_MS + 1);
    expect(again.events.map((item) => item.kind)).toEqual(['watch_alert']);
    expect(center.tasks.get(id)?.claim?.watchAlert?.repeatCount).toBe(1);
    expect(center.tasks.get(id)?.status).toBe('claimed');
    expect(center.tasks.get(id)?.claim).not.toBeNull();
  });

  it('心跳刷屏不刷真动静：报着平安但 5 分钟没有真动静照样判失联、放开文件', () => {
    const center = createCenter();
    const id = published(center);
    claimFor(center, 'feng', 'feng-s1');
    // 每 30 秒报一次平安，一直报到 5 分钟：进程在，但一件真事也没干。
    for (let at = NOW; at <= NOW + REAL_ACTIVITY_LOST_MS; at += 30_000) {
      expect(heartbeat(center, executor, { taskId: id }, at).error).toBe('');
    }
    expect((center.tasks.get(id)?.claim as { lastRealAt?: number } | undefined)?.lastRealAt).toBe(
      NOW,
    );
    expect(sweep(center, NOW + REAL_ACTIVITY_LOST_MS).changed).toEqual([]);
    const result = sweep(center, NOW + REAL_ACTIVITY_LOST_MS + 1);
    expect(result.changed).toEqual([id]);
    expect(result.events.map((item) => item.kind)).toEqual(['watch_alert']);
    expect(result.events[0]?.text).toContain('没有真动静');
    expect(center.tasks.get(id)?.status).toBe('claimed');
    expect(center.tasks.get(id)?.claim?.watchAlert?.kind).toBe('no_real_activity');
  });

  it('正在做的那一步超过它自己的超时：判失联、放开文件，不只是一条提醒', () => {
    const center = createCenter();
    const id = published(center);
    claimFor(center, 'feng', 'feng-s1');
    expect(
      heartbeat(center, executor, { taskId: id, doing: '等浏览器', doingSince: NOW }, NOW).error,
    ).toBe('');
    // 心跳报到第 4 分钟就断了（会话死了）：声明期内不插 90 秒卡死判定，也不按 5 分钟真动静判。
    expect(
      heartbeat(center, executor, { taskId: id, doing: '等浏览器' }, NOW + 4 * 60_000).error,
    ).toBe('');
    expect(sweep(center, NOW + DEFAULT_DOING_TIMEOUT_MS - 1).events).toEqual([]);
    expect(center.tasks.get(id)?.status).toBe('claimed');
    const late = sweep(center, NOW + DEFAULT_DOING_TIMEOUT_MS + 1);
    expect(late.changed).toEqual([id]);
    expect(late.events.map((item) => item.kind)).toEqual(['watch_alert']);
    expect(late.events[0]?.text).toContain('10 分钟没有进展');
    expect(center.tasks.get(id)?.status).toBe('claimed');
    expect(center.tasks.get(id)?.claim?.watchAlert?.kind).toBe('doing_timeout');
  });

  it('换了正在做的事重新算那一步的超时：前一步的 10 分钟不追着这一步算', () => {
    const center = createCenter();
    const id = published(center);
    claimFor(center, 'feng', 'feng-s1');
    expect(
      heartbeat(center, executor, { taskId: id, doing: '等浏览器', doingSince: NOW }, NOW).error,
    ).toBe('');
    const switchedAt = NOW + 5 * 60_000;
    expect(
      heartbeat(
        center,
        executor,
        { taskId: id, doing: '等接口', doingSince: switchedAt },
        switchedAt,
      ).error,
    ).toBe('');
    // 心跳报到这一步的第 4 分钟就断了：时限到了、心跳也断，才判失联。
    expect(
      heartbeat(center, executor, { taskId: id, doing: '等接口' }, switchedAt + 4 * 60_000).error,
    ).toBe('');
    // 前一步的 10 分钟到了，但现在是新的一步：不判失联。
    expect(sweep(center, NOW + DEFAULT_DOING_TIMEOUT_MS + 1).events).toEqual([]);
    expect(center.tasks.get(id)?.status).toBe('claimed');
    const late = sweep(center, switchedAt + DEFAULT_DOING_TIMEOUT_MS + 1);
    expect(late.events.map((item) => item.kind)).toEqual(['watch_alert']);
    expect(late.events[0]?.text).toContain('10 分钟没有进展');
    expect(center.tasks.get(id)?.status).toBe('claimed');
  });

  it('看门狗按最近的真动静到点：报平安不往后推，任务结了就不再等它', () => {
    const center = createCenter();
    const id = published(center);
    expect(nextWatchDeadline(center, NOW)).toBe(null);
    claimFor(center, 'feng', 'feng-s1');
    expect(nextWatchDeadline(center, NOW)).toBe(NOW + REAL_ACTIVITY_LOST_MS);
    expect(heartbeat(center, executor, { taskId: id }, NOW + 60_000).error).toBe('');
    expect(nextWatchDeadline(center, NOW + 60_000)).toBe(NOW + REAL_ACTIVITY_LOST_MS);
    expect(renew(center, executor, { taskId: id, note: '改到登录按钮了' }, NOW + 90_000).ok).toBe(
      true,
    );
    expect(nextWatchDeadline(center, NOW + 90_000)).toBe(NOW + 90_000 + REAL_ACTIVITY_LOST_MS);
    // 到点只报警：看门狗下一次只等顺延到期，不再空转。
    const at = NOW + 90_000 + REAL_ACTIVITY_LOST_MS + 1;
    sweep(center, at);
    expect(center.tasks.get(id)?.status).toBe('claimed');
    expect(nextWatchDeadline(center, at + 1)).toBe(at + WATCH_ALERT_REPEAT_MS);
  });

  it('没报过平安的照旧 30 分钟没续租标失联', () => {
    const center = createCenter();
    const id = published(center);
    claimFor(center, 'feng', 's1');
    expect(center.tasks.get(id)?.claim?.heartbeatAt).toBeUndefined();
    expect(sweep(center, NOW + LEASE_MS - 1).changed).toEqual([]);
    const result = sweep(center, NOW + LEASE_MS + 1);
    expect(result.changed).toEqual([id]);
    expect(result.events.map((item) => item.kind)).toEqual(['watch_alert']);
    expect(center.tasks.get(id)?.status).toBe('claimed');
  });
});

describe('任务中心：载入防御和判空回收', () => {
  const executor = { role: 'executor', memberId: 'feng', sessionId: 'feng-s1' } as const;
  const problemsOf = (center: Center) => (center as unknown as { problems: string[] }).problems;
  const legacyTasks = (items: object[]): CenterTask[] => items.map((item) => item as CenterTask);

  it('老存档缺字段不崩：兜底默认值，照常能看能派', () => {
    // 老行只有编号和状态，卡片、范围、依赖、失败记录全没有。
    const center = createCenter({
      tasks: legacyTasks([{ id: 't1', status: 'open' }]),
    });
    expect(() => viewCenter(center, NOW)).not.toThrow();
    expect(() => taskCard(center.tasks.get('t1')!)).not.toThrow();
    expect(followUpOf(center, 't1', 'feng')).toBeNull();
    const got = claim(center, dispatcher, { memberId: 'feng', sessionId: 'feng-s1' }, NOW);
    expect(got.ok).toBe(true);
    expect(center.tasks.get('t1')).toMatchObject({ claim: { memberId: 'feng' } });
  });

  it('不全的进行中老行也能看：没 claim 的 viewCenter 不崩', () => {
    const center = createCenter({
      tasks: legacyTasks([
        { id: 't1', title: '老任务', status: 'claimed', claim: null },
        { id: 't2', title: '另一件', status: 'open' },
      ]),
    });
    const view = viewCenter(center, NOW);
    expect(view.tasks.find((task) => task.id === 't1')?.leaseLeftMs).toBeNull();
    expect(view.tasks.find((task) => task.id === 't1')?.status).toBe('claimed');
    expect(view.counts.claimed).toBe(1);
  });

  it('非法状态原样保留不改成 open、不误派；依赖成环原样留着', () => {
    const center = createCenter({
      tasks: legacyTasks([
        { id: 't1', title: '坏状态', status: 'blocked' },
        { id: 't2', title: '正常', status: 'open' },
      ]),
    });
    expect(center.tasks.get('t1')?.status).toBe('blocked');
    expect(problemsOf(center).join('；')).toContain('t1');
    // 状态非法按原样隔离：任何状态计数都不含它。
    const view = viewCenter(center, NOW);
    expect(view.counts.open).toBe(1);
    expect(Object.values(view.counts).reduce((a, b) => a + b, 0)).toBe(1);
    // 领「正常」那件能成，坏状态那件派不出去。
    expect(claim(center, dispatcher, { taskId: 't2', memberId: 'feng' }, NOW).ok).toBe(true);
    const blocked = claim(center, dispatcher, { taskId: 't1', memberId: 'feng' }, NOW);
    expect(blocked.ok).toBe(false);
    // 依赖成环的两件也原样保留、记进 problems，互相等着谁都派不出去。
    const cycle = createCenter({
      tasks: legacyTasks([
        { id: 'c1', dependsOn: ['c2'], status: 'open' },
        { id: 'c2', dependsOn: ['c1'], status: 'open' },
      ]),
    });
    expect(problemsOf(cycle).join('；')).toContain('环');
    expect(cycle.tasks.get('c1')?.status).toBe('open');
    expect(claim(cycle, dispatcher, { taskId: 'c1', memberId: 'feng' }, NOW).ok).toBe(false);
  });

  it('进行中却没有领取记录：涉及领的那几个动作都回 ok:false 不崩', () => {
    const center = createCenter({
      tasks: legacyTasks([{ id: 't1', title: '孤儿', status: 'claimed', claim: null }]),
    });
    const actions: [string, () => ActionResult][] = [
      ['current', () => current(center, dispatcher, { taskId: 't1' })],
      ['renew', () => renew(center, dispatcher, { taskId: 't1' }, NOW)],
      ['heartbeat', () => heartbeat(center, executor, { taskId: 't1' }, NOW)],
      ['attachWorktree', () => attachWorktree(center, dispatcher, { taskId: 't1' }, NOW)],
      ['submit', () => submit(center, dispatcher, { taskId: 't1', changedFiles: [] }, NOW)],
      ['requeue', () => requeue(center, dispatcher, { taskId: 't1' }, NOW)],
      ['sessionFailed', () => sessionFailed(center, dispatcher, { taskId: 't1' }, NOW)],
    ];
    for (const [name, run] of actions) {
      const result = run();
      expect(result.ok, name).toBe(false);
      expect(result.error, name).not.toBe('');
    }
    expect(center.tasks.get('t1')?.status).toBe('claimed');
    expect(center.tasks.get('t1')?.claim).toBeNull();
  });

  it('sweep 统一回收没有领取记录的进行中任务：标失联、放开文件', () => {
    const center = createCenter({
      tasks: legacyTasks([{ id: 't1', title: '孤儿', status: 'claimed', claim: null }]),
    });
    const result = sweep(center, NOW + 1);
    expect(result.ok).toBe(true);
    expect(result.changed).toEqual(['t1']);
    expect(result.events.map((item) => item.kind)).toEqual(['lost']);
    expect(center.tasks.get('t1')).toMatchObject({ status: 'lost', claim: null });
    // 回收过一次后就不再动它。
    expect(sweep(center, NOW + 2).changed).toEqual([]);
  });

  it('待验收却没领取记录：edit 和 reject 都判空、不拼残缺 claim', () => {
    const center = createCenter({
      tasks: legacyTasks([{ id: 't1', title: '老交回', status: 'submitted', claim: null }]),
    });
    const edited = edit(
      center,
      scheduler,
      { taskId: 't1', changes: { goal: '改改' }, note: '改' },
      NOW,
    );
    expect(edited.ok).toBe(false);
    expect(center.tasks.get('t1')?.claim).toBeNull();
    const rejected = reject(center, scheduler, { taskId: 't1', reason: '重做' }, NOW);
    expect(rejected.ok).toBe(false);
    expect(center.tasks.get('t1')?.status).toBe('submitted');
  });
});

describe('任务中心：心跳失联回收和领取代际号', () => {
  const executor = { role: 'executor', memberId: 'feng', sessionId: 'feng-s1' } as const;

  it('报过心跳后失联也收得回来：5 分钟没再报就标失联、放开文件', () => {
    const center = createCenter();
    const id = published(center);
    claimFor(center, 'feng', 'feng-s1');
    expect(heartbeat(center, executor, { taskId: id }, NOW).error).toBe('');
    // 租期本来还有 30 分钟：心跳一断也要按时收，不能永远挂在进行中。
    sweep(center, NOW + HUNG_RELEASE_MS - 1);
    expect(center.tasks.get(id)?.status).toBe('claimed');
    const result = sweep(center, NOW + HUNG_RELEASE_MS + 1);
    expect(result.changed).toEqual([id]);
    expect(result.events.map((item) => item.kind)).toEqual(['watch_alert']);
    expect(result.events[0]?.text).toContain('报过平安');
    expect(center.tasks.get(id)?.status).toBe('claimed');
    expect(center.tasks.get(id)?.claim).not.toBeNull();
    // 上级把这件放回队里，别人才领得到。
    expect(requeue(center, dispatcher, { taskId: id }, NOW + HUNG_RELEASE_MS + 2).ok).toBe(true);
    expect(
      claim(center, dispatcher, { memberId: 'marvis', sessionId: 'm1' }, NOW + HUNG_RELEASE_MS + 3)
        .ok,
    ).toBe(true);
  });

  it('一直报着心跳但这一段挂了 12 小时还没交，也照样标失联', () => {
    const center = createCenter();
    const id = published(center);
    claimFor(center, 'feng', 'feng-s1');
    expect(heartbeat(center, executor, { taskId: id }, NOW + MAX_CLAIM_MS).error).toBe('');
    const result = sweep(center, NOW + MAX_CLAIM_MS + 1);
    expect(result.changed).toEqual([id]);
    expect(result.events.map((item) => item.kind)).toEqual(['watch_alert']);
    expect(result.events[0]?.text).toContain('12 小时');
    expect(center.tasks.get(id)?.status).toBe('claimed');
  });

  it('旧会话迟到的交回被代际号挡住：换人以后交、放回、报失败都不算数', () => {
    const center = createCenter();
    const id = published(center);
    claimFor(center, 'feng', 'feng-s1');
    const firstEpoch = center.tasks.get(id)!.claim!.claimEpoch!;
    expect(typeof firstEpoch).toBe('number');
    // 会话没了，派活放回队里，另一个人重新领：代际号往前走。
    expect(requeue(center, dispatcher, { taskId: id, claimEpoch: firstEpoch }, NOW + 1).ok).toBe(
      true,
    );
    expect(claim(center, dispatcher, { memberId: 'marvis', sessionId: 'm1' }, NOW + 2).ok).toBe(
      true,
    );
    const secondEpoch = center.tasks.get(id)!.claim!.claimEpoch!;
    expect(secondEpoch).toBeGreaterThan(firstEpoch);

    const late = { taskId: id, changedFiles: [] as string[], claimEpoch: firstEpoch };
    for (const [name, result] of [
      ['submit', submit(center, dispatcher, late, NOW + 3)],
      ['requeue', requeue(center, dispatcher, late, NOW + 4)],
      ['sessionFailed', sessionFailed(center, dispatcher, late, NOW + 5)],
    ] as const) {
      expect(result.ok, name).toBe(false);
      expect(result.error, name).toContain('代际');
    }
    // 挡住迟到的以后，这一代照常交得了。
    expect(center.tasks.get(id)?.status).toBe('claimed');
    expect(center.tasks.get(id)?.claim?.memberId).toBe('marvis');
    expect(
      submit(
        center,
        dispatcher,
        { taskId: id, changedFiles: ['src/login/a.ts'], claimEpoch: secondEpoch },
        NOW + 6,
      ).ok,
    ).toBe(true);
  });

  it('bySelf 心跳不误缩租期：主助手替主会话报平安还是 4 小时，成员的心跳照旧 30 分钟', () => {
    const center = createCenter();
    const id = published(center);
    expect(
      startBySelf(
        center,
        scheduler,
        { taskId: id, who: 'Claude 主会话', sessionId: 'main-s1' },
        NOW,
      ).error,
    ).toBe('');
    expect(center.tasks.get(id)?.claim).toMatchObject({
      bySelf: true,
      sessionId: 'main-s1',
      leaseUntil: NOW + SELF_LEASE_MS,
    });
    // 主脑替主会话报平安：租期按主会话算，不缩成 30 分钟。
    expect(heartbeat(center, scheduler, { taskId: id }, NOW + 10).error).toBe('');
    expect(center.tasks.get(id)?.claim).toMatchObject({
      heartbeatAt: NOW + 10,
      leaseUntil: NOW + 10 + SELF_LEASE_MS,
    });

    const other = published(center, { writeScope: ['src/other'] });
    claimFor(center, 'feng', 'feng-s1');
    expect(heartbeat(center, executor, { taskId: other }, NOW + 20).error).toBe('');
    expect(center.tasks.get(other)?.claim?.leaseUntil).toBe(NOW + 20 + LEASE_MS);
    // 成员领的活不归主脑报平安。
    expect(heartbeat(center, scheduler, { taskId: other }, NOW + 30).error).toContain(
      '主助手只给自己接的活报',
    );

    // 按成员的 5 分钟不误杀主会话；到它自己的 4 小时才收。
    sweep(center, NOW + HUNG_RELEASE_MS - 1);
    expect(center.tasks.get(id)?.status).toBe('claimed');
    expect(center.tasks.get(other)?.status).toBe('claimed');
    expect(sweep(center, NOW + SELF_LEASE_MS + 11).changed).toContain(id);
    expect(center.tasks.get(id)?.status).toBe('claimed');
  });
});

describe('任务中心：交回版本与主会话自做', () => {
  it('交回带提交号和分支，验收时存着看；没写的照旧能交、不编一个', () => {
    const center = createCenter();
    const id = published(center);
    claimFor(center, 'feng');
    const sent = submit(
      center,
      dispatcher,
      {
        taskId: id,
        changedFiles: ['src/login/a.ts'],
        commit: 'abc1234',
        branch: 'feat/login',
      },
      NOW,
    );
    expect(sent.ok).toBe(true);
    expect(center.tasks.get(id)?.submission).toMatchObject({
      version: 1,
      changedFiles: ['src/login/a.ts'],
      commit: 'abc1234',
      branch: 'feat/login',
    });
    // 界面和验收看到的是同一份交回：改动、提交号、分支都在。
    expect(viewCenter(center, NOW).tasks.find((task) => task.id === id)?.submission).toMatchObject({
      commit: 'abc1234',
      branch: 'feat/login',
    });
    expect(accept(center, scheduler, { taskId: id }, NOW).error).toBe('');

    const other = published(center, { writeScope: ['src/login/b.ts'] });
    claimFor(center, 'feng', 'feng-s2');
    expect(submit(center, dispatcher, { taskId: other, changedFiles: [] }, NOW).ok).toBe(true);
    expect(center.tasks.get(other)?.submission).toMatchObject({ commit: '', branch: '' });
  });

  it('交回的是旧版本：验收不放过，退回照新版补做再收', () => {
    const center = createCenter();
    const id = published(center);
    claimFor(center, 'feng');
    submit(
      center,
      dispatcher,
      { taskId: id, changedFiles: ['src/login/a.ts'], commit: 'abc1234' },
      NOW,
    );
    // 另一个进程把需求改了、写进存档：这件成了第 2 版，交回还停在第 1 版做的。
    const drifted = createCenter({
      tasks: snapshotOf(center).tasks.map((task) =>
        task.id === id ? { ...task, version: 2, versionNote: '补上记住登录状态' } : task,
      ),
    });
    const stale = accept(drifted, scheduler, { taskId: id }, NOW);
    expect(stale.ok).toBe(false);
    expect(stale.error).toContain('第 1 版');
    expect(stale.error).toContain('第 2 版（补上记住登录状态）');
    expect(drifted.tasks.get(id)?.status).toBe('submitted');

    // 退回照新版补做，按第 3 版重新交过，验收才收。
    expect(
      edit(
        drifted,
        scheduler,
        { taskId: id, changes: { goal: '还要记住登录状态' }, note: '补上记住登录状态' },
        NOW,
      ).ok,
    ).toBe(true);
    expect(
      submit(
        drifted,
        dispatcher,
        { taskId: id, changedFiles: ['src/login/a.ts'], commit: 'def5678', branch: 'feat/login' },
        NOW,
      ).ok,
    ).toBe(true);
    expect(drifted.tasks.get(id)?.submission?.version).toBe(3);
    expect(accept(drifted, scheduler, { taskId: id }, NOW).error).toBe('');
    expect(drifted.tasks.get(id)?.status).toBe('accepted');
  });

  it('待验收却没有交回记录：不验收，让放回队里重新交', () => {
    const center = createCenter();
    const id = published(center);
    claimFor(center, 'feng');
    submit(center, dispatcher, { taskId: id, changedFiles: ['src/login/a.ts'] }, NOW);
    const broken = createCenter({
      tasks: snapshotOf(center).tasks.map((task) =>
        task.id === id ? { ...task, submission: null } : task,
      ),
    });
    const result = accept(broken, scheduler, { taskId: id }, NOW);
    expect(result.ok).toBe(false);
    expect(result.error).toContain('交回记录');
    expect(broken.tasks.get(id)?.status).toBe('submitted');
  });

  it('主会话自做的打勾记下自做；成员领了交回的不带这个标记，存档读回来照样分得清', () => {
    const center = createCenter();
    const mine = published(center);
    expect(
      accept(center, scheduler, { taskId: mine, note: '主会话做完，提交 abc1234' }, NOW).error,
    ).toBe('');
    expect(center.tasks.get(mine)?.doneBySelf).toBe(true);
    expect(viewCenter(center, NOW).tasks.find((task) => task.id === mine)?.doneBySelf).toBe(true);

    const id = published(center, { writeScope: ['src/login/b.ts'] });
    claimFor(center, 'feng');
    submit(center, dispatcher, { taskId: id, changedFiles: ['src/login/b.ts'] }, NOW);
    accept(center, scheduler, { taskId: id }, NOW);
    expect(center.tasks.get(id)?.doneBySelf).toBe(false);
    expect(viewCenter(center, NOW).tasks.find((task) => task.id === id)?.doneBySelf).toBe(false);

    const reloaded = createCenter(snapshotOf(center));
    expect(reloaded.tasks.get(mine)?.doneBySelf).toBe(true);
    expect(reloaded.tasks.get(id)?.doneBySelf).toBe(false);
    // 老存档没有这个字段：读成「不是自做」，不崩。
    const old = createCenter({
      tasks: snapshotOf(center).tasks.map((task) => {
        const copy = { ...task };
        delete copy.doneBySelf;
        return copy;
      }),
    });
    expect(old.tasks.get(mine)?.doneBySelf).toBe(false);
  });

  it('用量按任务编号记到任务上；只带空会话的不记，不误记到别件', () => {
    const center = createCenter();
    const id = published(center);
    claimFor(center, 'feng', 'feng-s1');
    // 不带编号也不带会话：不知道记到哪件，直接不记（老任务 lastSessionId 多半是空串，按空串匹配会记错件）。
    expect(recordUsage(center, dispatcher, { tokenReported: true, used: 100 }, NOW).ok).toBe(false);
    expect(recordUsage(center, dispatcher, { sessionId: '', used: 100 }, NOW).ok).toBe(false);
    expect(center.tasks.get(id)?.usage?.input).toBe(0);

    expect(
      recordUsage(
        center,
        dispatcher,
        {
          taskId: id,
          tokenReported: true,
          used: 100,
          size: 4000,
          costReported: true,
          cost: 0.3,
          currency: 'CNY',
        },
        NOW,
      ).ok,
    ).toBe(true);
    expect(center.tasks.get(id)?.usage).toMatchObject({
      input: 100,
      contextSize: 4000,
      cost: 0.3,
      currency: 'CNY',
      tokenReported: true,
      costReported: true,
    });
    // 按会话记的照旧归账，两笔叠加。
    expect(
      recordUsage(center, dispatcher, { sessionId: 'feng-s1', tokenReported: true, used: 5 }, NOW)
        .ok,
    ).toBe(true);
    expect(center.tasks.get(id)?.usage?.input).toBe(105);
    // 编号写错的报找不到，不落到别的任务上。
    expect(
      recordUsage(center, dispatcher, { taskId: 't999', tokenReported: true, used: 1 }, NOW).error,
    ).toContain('找不到任务');
  });
});

describe('任务中心：依赖与超时（Z4/Z6/Z11）', () => {
  // Z4：主会话自接（startBySelf）和直接打勾（accept selfHeld）也要查依赖。
  it('自接查依赖：前面的没做完接不了，做完了才接得了；暂停和有下级不挡自接（不套 blockedReason）', () => {
    const center = createCenter();
    const first = published(center, { writeScope: ['a'] });
    const second = published(center, { writeScope: ['b'], dependsOn: [first] });
    // 依赖没做完：自接被挡，错误里点名卡在前面的哪件。
    const blocked = startBySelf(center, scheduler, { taskId: second, who: 'Claude 主会话' }, NOW);
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toContain(first);
    expect(center.tasks.get(second)?.status).toBe('open');
    // 暂停不该挡主会话自接：自接不套 blockedReason，暂停、有下级都不挡自接。
    setPaused(center, user, true, NOW);
    const pausedOk = startBySelf(
      center,
      scheduler,
      { taskId: first, who: 'Claude 主会话' },
      NOW + 1,
    );
    expect(pausedOk.error).toBe('');
    setPaused(center, user, false, NOW + 2);
    // 前面这件做完、验收过：依赖才算满足。
    claimFor(center, 'feng', 'feng-s1');
    submit(center, dispatcher, { taskId: first, changedFiles: ['a/x'] }, NOW + 3);
    accept(center, scheduler, { taskId: first }, NOW + 4);
    // 前面做完了：自接成功。
    const ok = startBySelf(center, scheduler, { taskId: second, who: 'Claude 主会话' }, NOW + 5);
    expect(ok.error).toBe('');
    expect(center.tasks.get(second)?.claim).toMatchObject({
      memberId: 'Claude 主会话',
      bySelf: true,
    });
  });

  it('主会话直接打勾也查依赖：前面的没做完不给过，做完才给过；不因暂停误拒', () => {
    const center = createCenter();
    const first = published(center, { writeScope: ['a'] });
    const second = published(center, { writeScope: ['b'], dependsOn: [first] });
    setPaused(center, user, true, NOW);
    // 依赖没做完就打勾：挡住（不是因为暂停——暂停本身不挡主会话打勾）。
    const blocked = accept(
      center,
      scheduler,
      { taskId: second, note: '主会话做完了，提交 abc1234' },
      NOW,
    );
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toContain(first);
    expect(center.tasks.get(second)?.status).toBe('open');
    setPaused(center, user, false, NOW + 1);
    // 无依赖的照常打勾过。
    const noDeps = published(center, { writeScope: ['c'] });
    // 依赖这件还没做完：带依赖的分组也打勾不过。
    const parent = publish(
      center,
      scheduler,
      { title: '分组', container: true, dependsOn: [first] },
      NOW + 2,
    ).task!.id;
    expect(
      accept(center, scheduler, { taskId: parent, note: '分组自己收' }, NOW + 3).error,
    ).toContain(first);
    // 依赖这件自接、打勾做完。
    expect(
      startBySelf(center, scheduler, { taskId: first, who: 'Claude 主会话' }, NOW + 4).error,
    ).toBe('');
    expect(accept(center, scheduler, { taskId: first, note: '提交 abc1234' }, NOW + 5).error).toBe(
      '',
    );
    // 依赖满足后：无依赖的、带依赖的分组都能打勾过。
    expect(accept(center, scheduler, { taskId: noDeps, note: '提交 def5678' }, NOW + 6).error).toBe(
      '',
    );
    expect(accept(center, scheduler, { taskId: parent, note: '分组自己收' }, NOW + 7).error).toBe(
      '',
    );
    expect(center.tasks.get(parent)?.status).toBe('accepted');
  });

  // Z6：待验收太久只发一次催验事件，不释放写范围。
  it('待验收超时催一次验、不重复、不释放写范围；没到点不催', () => {
    const center = createCenter();
    const reviewed = published(center, { writeScope: ['src/a'] });
    claimFor(center, 'feng', 'feng-s1');
    submit(center, dispatcher, { taskId: reviewed, changedFiles: ['src/a/x.ts'] }, NOW);
    // 另一件写范围撞上的：待验收占着写范围，它领不到。
    const clash = published(center, { writeScope: ['src/a'] });
    expect(claim(center, dispatcher, { memberId: 'marvis', sessionId: 'm1' }, NOW).ok).toBe(false);
    // 没到点：不催，也没有催验事件。
    const early = sweep(center, NOW + REVIEW_NUDGE_MS - 1);
    expect(early.events.filter((e) => e.kind === 'awaiting_review_too_long')).toHaveLength(0);
    // 到点：催一次，任务仍是待验收、claim 还在、写范围还占着。
    const due = sweep(center, NOW + REVIEW_NUDGE_MS + 1);
    const nudges = due.events.filter((e) => e.kind === 'awaiting_review_too_long');
    expect(nudges).toHaveLength(1);
    expect(nudges[0]?.taskId).toBe(reviewed);
    expect(nudges[0]?.text).toContain('催');
    expect(due.changed).toContain(reviewed);
    expect(center.tasks.get(reviewed)).toMatchObject({ status: 'submitted' });
    expect(center.tasks.get(reviewed)?.claim).not.toBeNull();
    expect(center.tasks.get(reviewed)?.reviewNudgedAt).toBe(NOW + REVIEW_NUDGE_MS + 1);
    expect(
      claim(center, dispatcher, { memberId: 'marvis', sessionId: 'm1' }, NOW + REVIEW_NUDGE_MS + 1)
        .ok,
    ).toBe(false);
    expect(center.tasks.get(clash)?.status).toBe('open');
    // 再扫几次：去重标记在，不再发。
    const again = sweep(center, NOW + REVIEW_NUDGE_MS + 2);
    expect(again.events.filter((e) => e.kind === 'awaiting_review_too_long')).toHaveLength(0);
  });

  it('催验标记在改需求重交后清空，新一轮到点还能再催', () => {
    const center = createCenter();
    const id = published(center, { writeScope: ['a'] });
    claimFor(center, 'feng', 'feng-s1');
    submit(center, dispatcher, { taskId: id, changedFiles: ['a/x'] }, NOW);
    const first = sweep(center, NOW + REVIEW_NUDGE_MS + 1);
    expect(first.events.filter((e) => e.kind === 'awaiting_review_too_long')).toHaveLength(1);
    // 改需求后退回，重新交回：催验标记清空，能再催一次。
    edit(
      center,
      scheduler,
      { taskId: id, changes: { goal: '改主意了' }, note: '改目标' },
      NOW + REVIEW_NUDGE_MS + 2,
    );
    reject(center, scheduler, { taskId: id, note: '退回照新版补做' }, NOW + REVIEW_NUDGE_MS + 3);
    claimFor(center, 'feng', 'feng-s2');
    submit(center, dispatcher, { taskId: id, changedFiles: ['a/x'] }, NOW + REVIEW_NUDGE_MS + 4);
    expect(center.tasks.get(id)?.reviewNudgedAt).toBeNull();
    const second = sweep(center, NOW + 2 * REVIEW_NUDGE_MS + 5);
    expect(second.events.filter((e) => e.kind === 'awaiting_review_too_long')).toHaveLength(1);
  });

  // Z11：标题上限独立报错、edit 兼容老标题、blockedReason 拦 needsSplit。
  it('标题超长独立报错，不拼成「缺标题」；上限内照常发布', () => {
    const center = createCenter();
    const tooLong = publish(center, scheduler, leaf({ title: '长'.repeat(TITLE_MAX + 1) }), NOW);
    expect(tooLong.ok).toBe(false);
    expect(tooLong.error).toContain('标题最多');
    expect(tooLong.error).not.toContain('缺标题');
    expect(tooLong.error).not.toContain('不够清楚');
    // 正好到上限：能发布。
    expect(publish(center, scheduler, leaf({ title: '短'.repeat(TITLE_MAX) }), NOW).error).toBe('');
    // 界面粗任务也走同一个上限。
    expect(publish(center, user, { title: '长'.repeat(TITLE_MAX + 1) }, NOW).error).toContain(
      '标题最多',
    );
  });

  it('edit 改标题超长拦住，但不动标题的老存档超长标题放过', () => {
    const center = createCenter();
    const id = published(center);
    const bad = edit(
      center,
      scheduler,
      { taskId: id, changes: { title: '长'.repeat(TITLE_MAX + 1) }, note: '改标题' },
      NOW,
    );
    expect(bad.ok).toBe(false);
    expect(bad.error).toContain('标题最多');
    // 老存档里本来就是超长标题：edit 别的地方，不锁死。
    center.tasks.get(id)!.title = '长'.repeat(TITLE_MAX + 5);
    const ok = edit(
      center,
      scheduler,
      { taskId: id, changes: { goal: '改目标' }, note: '只改目标' },
      NOW + 1,
    );
    expect(ok.error).toBe('');
    expect(center.tasks.get(id)?.title).toBe('长'.repeat(TITLE_MAX + 5));
  });

  it('待拆的粗任务 blockedReason 标出来、领不了；补全后能领', () => {
    const center = createCenter();
    const id = publish(center, user, { title: '改一下登录页' }, NOW).task!.id;
    const task = center.tasks.get(id)!;
    expect(task.needsSplit).toBe(true);
    expect(blockedReason(center, task)).toBe('等主助手补步骤');
    expect(viewCenter(center, NOW).tasks.find((t) => t.id === id)?.blocked).toBe('等主助手补步骤');
    // 没点名时返回「没有能领的」；点名这件时能看清为什么领不了。
    expect(claimFor(center, 'feng').empty).toBe(true);
    expect(
      claim(center, dispatcher, { memberId: 'feng', sessionId: 'f1', taskId: id }, NOW).error,
    ).toContain('补步骤');
    // 补全步骤等：needsSplit 清掉，就能领了。
    edit(
      center,
      scheduler,
      {
        taskId: id,
        changes: {
          goal: '登录按钮点了有反应',
          steps: ['改 src/login/Button.tsx'],
          verify: '跑单测',
          writeScope: ['src/login'],
        },
        note: '拆细了',
      },
      NOW + 1,
    );
    expect(blockedReason(center, center.tasks.get(id)!)).toBe('');
    expect(claimFor(center, 'feng').task?.id).toBe(id);
  });

  // Z12：等本人的件只留在右栏「等你处理」，自动派和列候选都挡；点名领的照样能领。
  it('等本人的件自动派不领、排队原因写等本人处理；点名领的照领', () => {
    const center = createCenter();
    const id = published(center, { taskType: '等本人' });
    const task = center.tasks.get(id)!;
    expect(blockedReason(center, task)).toBe('等本人处理');
    // 派活照 viewCenter 的 blocked 选件：这件挡着，自动派整轮都不碰它。
    expect(viewCenter(center, NOW).tasks.find((item) => item.id === id)?.blocked).toBe(
      '等本人处理',
    );
    // 没点名：一件也领不到；点名要这件也领不了，报的是同一个原因。
    expect(claimFor(center, 'feng').empty).toBe(true);
    expect(
      claim(center, dispatcher, { memberId: 'feng', sessionId: 'f1', taskId: id }, NOW).error,
    ).toContain('等本人处理');
    // 用户或主助手按编号点名领（manual）：照领。
    const manual = claim(
      center,
      dispatcher,
      { memberId: 'feng', sessionId: 'f2', taskId: id, manual: true },
      NOW,
    );
    expect(manual.error).toBe('');
    expect(manual.task?.status).toBe('claimed');
    // 老存档只写了标题前缀的也认。
    const legacy = published(center, { title: '等本人：定一下配色', writeScope: ['src/theme'] });
    expect(blockedReason(center, center.tasks.get(legacy)!)).toBe('等本人处理');
  });
});

// 缺卡 3 的收尾出口：Z7 合并卡住有上限地重试 + 人工出口、Z9 作废能重开、Z10 显式编号推进序号、M8 上级等下级并完再收。
describe('任务中心：收尾出口', () => {
  it('显式 t7 的编号把序号推到它后面，自动编号不撞号；mcp- 开头的照收不拒', () => {
    const center = createCenter();
    const explicit = publish(center, scheduler, leaf({ id: 't7', writeScope: ['src/a'] }), NOW);
    expect(explicit.error).toBe('');
    expect(explicit.task?.id).toBe('t7');
    expect(center.seq).toBe(7);
    // 后面自动编号接着 t8 往上走，不会撞到 t7、也不会撞一次就停一次。
    expect(published(center, { writeScope: ['src/b'] })).toBe('t8');
    // 真撞号照旧拦住，号不被吃掉。
    const dup = publish(center, scheduler, leaf({ id: 't8', writeScope: ['src/c'] }), NOW);
    expect(dup.ok).toBe(false);
    expect(dup.error).toContain('已经有了');
    expect(center.seq).toBe(8);
    // 派活双写记的 mcp-… 编号照收，不因为不是 tN 就被拒。
    const mirrored = publish(
      center,
      scheduler,
      leaf({ id: 'mcp-abc', writeScope: ['src/d'], fromDispatch: true }),
      NOW,
    );
    expect(mirrored.error).toBe('');
    expect(mirrored.task?.id).toBe('mcp-abc');
  });

  it('上级等下级把改动并回去才收：下级还等着并，上级还是排队中', () => {
    const center = createCenter();
    const parent = publish(center, scheduler, leaf({ container: true }), NOW).task!.id;
    const child = published(center, { parentId: parent, writeScope: ['a'] });
    claimFor(center, 'feng');
    attachWorktree(center, dispatcher, { taskId: child, worktreePath: 'D:/副本/t1' }, NOW);
    submit(center, dispatcher, { taskId: child, changedFiles: ['a/x.ts'] }, NOW);
    accept(center, scheduler, { taskId: child }, NOW);
    expect(center.tasks.get(child)?.merge?.status).toBe('pending');
    expect(center.tasks.get(parent)?.status).toBe('open');
    // 并回去了：上级这时才跟着通过。
    const merged = mergeDone(center, dispatcher, { taskId: child, ok: true }, NOW + 1);
    expect(merged.changed).toContain(parent);
    expect(center.tasks.get(parent)?.status).toBe('accepted');
  });

  it('改动没并回去：记下试了几次和下次再并的时刻，到点自动再并，次数用完留在已完成等人工', () => {
    const center = createCenter();
    const id = published(center);
    claimFor(center, 'feng');
    attachWorktree(center, dispatcher, { taskId: id, worktreePath: 'D:/副本/t1' }, NOW);
    submit(center, dispatcher, { taskId: id, changedFiles: ['src/login/a.ts'] }, NOW);
    accept(center, scheduler, { taskId: id }, NOW);
    mergeDone(center, dispatcher, { taskId: id, ok: false, error: '冲突 src/login/a.ts' }, NOW);
    expect(center.tasks.get(id)?.merge).toMatchObject({
      status: 'blocked',
      attempts: 1,
      nextRetryAt: NOW + 30_000,
    });
    // 还是已完成这份终态，不退回待重新安排。
    expect(center.tasks.get(id)?.status).toBe('accepted');
    const retryEvents = (at: number) =>
      sweep(center, at).events.filter((e) => e.kind === 'merge_retry').length;
    // 还没到点：不动。
    expect(retryEvents(NOW + 29_999)).toBe(0);
    expect(center.tasks.get(id)?.merge?.status).toBe('blocked');
    // 到点：自动再并（派活看到 pending 就再并一次），失败次数留着。
    expect(retryEvents(NOW + 30_000)).toBe(1);
    expect(center.tasks.get(id)?.merge).toMatchObject({ status: 'pending', attempts: 1 });
    mergeDone(center, dispatcher, { taskId: id, ok: false, error: '还是冲突' }, NOW + 30_001);
    expect(center.tasks.get(id)?.merge).toMatchObject({
      status: 'blocked',
      attempts: 2,
      nextRetryAt: NOW + 30_001 + 2 * 60_000,
    });
    // 再撞三次到上限：之后不再自动再并，停在「已完成、改动没并回去」。
    for (let round = 0; round < 3; round += 1) {
      const at = center.tasks.get(id)!.merge!.nextRetryAt!;
      expect(retryEvents(at)).toBe(1);
      mergeDone(center, dispatcher, { taskId: id, ok: false, error: '还是冲突' }, at + 1);
    }
    expect(center.tasks.get(id)?.merge).toMatchObject({ status: 'blocked', attempts: 5 });
    expect(center.tasks.get(id)?.status).toBe('accepted');
    expect(retryEvents(NOW + 24 * 60 * 60_000)).toBe(0);
  });

  it('冲突解决后主助手再验收一次就再并：重试次数照留，还是终态', () => {
    const center = createCenter();
    const id = published(center);
    claimFor(center, 'feng');
    attachWorktree(center, dispatcher, { taskId: id, worktreePath: 'D:/副本/t1' }, NOW);
    submit(center, dispatcher, { taskId: id, changedFiles: ['src/login/a.ts'] }, NOW);
    accept(center, scheduler, { taskId: id }, NOW);
    mergeDone(center, dispatcher, { taskId: id, ok: false, error: '冲突' }, NOW);
    const retry = accept(center, scheduler, { taskId: id }, NOW + 1000);
    expect(retry.events[0]?.kind).toBe('merge_retry');
    expect(center.tasks.get(id)?.merge).toMatchObject({ status: 'pending', attempts: 1 });
    expect(center.tasks.get(id)?.status).toBe('accepted');
    // 再并成了：并完了。
    mergeDone(center, dispatcher, { taskId: id, ok: true }, NOW + 2000);
    expect(center.tasks.get(id)?.merge?.status).toBe('merged');
  });

  it('并不回去的人手出口：主助手标已手工并回，排在后面的能开工；执行、用户不能冒充', () => {
    const center = createCenter();
    const first = published(center);
    const second = published(center, { writeScope: ['docs/说明.md'], dependsOn: [first] });
    claimFor(center, 'feng');
    attachWorktree(center, dispatcher, { taskId: first, worktreePath: 'D:/副本/t1' }, NOW);
    submit(center, dispatcher, { taskId: first, changedFiles: ['src/login/a.ts'] }, NOW);
    accept(center, scheduler, { taskId: first }, NOW);
    mergeDone(center, dispatcher, { taskId: first, ok: false, error: '冲突' }, NOW);
    // 排在后面的还等着。
    expect(claimFor(center, 'marvis', 'm1').empty).toBe(true);
    expect(
      mergeDone(
        center,
        { role: 'executor', memberId: 'feng' },
        { taskId: first, ok: true, manual: true },
        NOW,
      ).error,
    ).toContain('不能做这件事');
    const byHand = mergeDone(center, scheduler, { taskId: first, ok: true, manual: true }, NOW + 1);
    expect(byHand.ok).toBe(true);
    expect(center.tasks.get(first)?.merge).toMatchObject({ status: 'merged', manual: true });
    expect(claimFor(center, 'marvis', 'm1').task?.id).toBe(second);
  });

  it('放弃自动合并也放行后面的：改动交给人手工处理，不卡着等一件永远并不回来的', () => {
    const center = createCenter();
    const first = published(center);
    const second = published(center, { writeScope: ['docs/说明.md'], dependsOn: [first] });
    claimFor(center, 'feng');
    attachWorktree(center, dispatcher, { taskId: first, worktreePath: 'D:/副本/t1' }, NOW);
    submit(center, dispatcher, { taskId: first, changedFiles: ['src/login/a.ts'] }, NOW);
    accept(center, scheduler, { taskId: first }, NOW);
    mergeDone(center, dispatcher, { taskId: first, ok: false, error: '两边都改了这一行' }, NOW);
    expect(viewCenter(center, NOW).tasks.find((task) => task.id === second)?.blocked).toContain(
      '并回去',
    );
    const given = mergeDone(
      center,
      scheduler,
      { taskId: first, abandon: true, error: '人工合到主干' },
      NOW + 1,
    );
    expect(given.ok).toBe(true);
    expect(given.events[0]?.kind).toBe('merge_abandoned');
    expect(center.tasks.get(first)?.merge).toMatchObject({
      status: 'abandoned',
      error: '人工合到主干',
    });
    expect(viewCenter(center, NOW + 2).tasks.find((task) => task.id === second)?.blocked).toBe('');
    expect(claimFor(center, 'marvis', 'm1').task?.id).toBe(second);
  });

  it('作废的件能重开：残留清干净、放回队里；上级已经结了的不许重开', () => {
    const center = createCenter();
    const id = published(center);
    claimFor(center, 'feng');
    attachWorktree(center, dispatcher, { taskId: id, worktreePath: 'D:/副本/t1' }, NOW);
    submit(center, dispatcher, { taskId: id, changedFiles: ['src/login/a.ts'] }, NOW);
    cancel(center, scheduler, { taskId: id, reason: '先不做了' }, NOW);
    expect(center.tasks.get(id)?.status).toBe('cancelled');
    const again = reassign(center, scheduler, { taskId: id }, NOW + 1);
    expect(again.ok).toBe(true);
    expect(again.events[0]?.kind).toBe('reopened');
    expect(center.tasks.get(id)).toMatchObject({
      status: 'open',
      claim: null,
      submission: null,
      review: null,
      workspace: null,
      merge: null,
      cancelReason: '',
      finishedAt: null,
    });
    expect(claimFor(center, 'marvis', 'm1').task?.id).toBe(id);

    // 上级已经结了的：不许重开，免得「上级结了、下级还在做」。
    const parent = publish(center, scheduler, leaf({ container: true, moreRounds: true }), NOW + 2)
      .task!.id;
    const child = published(center, { parentId: parent, writeScope: ['b'] });
    cancel(center, scheduler, { taskId: child, reason: '不做了' }, NOW + 3);
    expect(accept(center, scheduler, { taskId: parent, note: '主会话自己收' }, NOW + 4).error).toBe(
      '',
    );
    expect(center.tasks.get(parent)?.status).toBe('accepted');
    const denied = reassign(center, scheduler, { taskId: child }, NOW + 5);
    expect(denied.ok).toBe(false);
    expect(denied.error).toContain('不能重开');
    expect(center.tasks.get(child)?.status).toBe('cancelled');
    // 只有调度能重开。
    cancel(center, scheduler, { taskId: id, reason: '再作废一次' }, NOW + 6);
    expect(reassign(center, user, { taskId: id }, NOW + 7).ok).toBe(false);
    expect(center.tasks.get(id)?.status).toBe('cancelled');
  });
});

describe('任务中心：界面右栏的取消、放回排队、重新打开', () => {
  it('用户能取消排队中的件，原因照记、actor 是用户', () => {
    const center = createCenter();
    const id = published(center);
    const result = cancel(center, user, { taskId: id, reason: '在界面取消' }, NOW);
    expect(result.error).toBe('');
    expect(center.tasks.get(id)?.status).toBe('cancelled');
    expect(center.tasks.get(id)?.cancelReason).toBe('在界面取消');
    expect(result.events[0]).toMatchObject({ actor: 'user', kind: 'cancelled' });
    expect(result.events[0]?.text).toContain('在界面取消');
  });

  it('进行中的件用户不能从界面取消', () => {
    const center = createCenter();
    const id = published(center);
    claimFor(center, 'feng');
    expect(center.tasks.get(id)?.status).toBe('claimed');
    const result = cancel(center, user, { taskId: id, reason: '在界面取消' }, NOW);
    expect(result.ok).toBe(false);
    expect(result.error).toContain('进行中和待验收的件不能在这里取消');
    expect(center.tasks.get(id)?.status).toBe('claimed');
  });

  it('用户能把卡住的件放回排队，记在界面放回排队', () => {
    const center = createCenter();
    const id = published(center);
    claimFor(center, 'feng');
    stuck(center, dispatcher, { taskId: id, reason: '找不到文件' }, NOW);
    expect(center.tasks.get(id)?.status).toBe('stuck');
    const result = reassign(center, user, { taskId: id }, NOW + 1);
    expect(result.error).toBe('');
    expect(center.tasks.get(id)?.status).toBe('open');
    expect(result.events[0]).toMatchObject({
      actor: 'user',
      kind: 'reassigned',
      text: '在界面放回排队',
    });
  });

  it('进行中的件用户不能从界面放回排队', () => {
    const center = createCenter();
    const id = published(center);
    claimFor(center, 'feng');
    const result = reassign(center, user, { taskId: id }, NOW);
    expect(result.ok).toBe(false);
    expect(result.error).toContain('进行中和待验收的件不能在这里放回排队');
    expect(center.tasks.get(id)?.status).toBe('claimed');
  });

  it('用户放回排队忽略点名，不换人', () => {
    const center = createCenter();
    const id = published(center);
    claimFor(center, 'feng');
    stuck(center, dispatcher, { taskId: id, reason: '找不到文件' }, NOW);
    const result = reassign(center, user, { taskId: id, memberId: 'marvis' }, NOW + 1);
    expect(result.error).toBe('');
    expect(center.tasks.get(id)?.status).toBe('open');
    expect(center.tasks.get(id)?.pinnedMember).toBe('');
    expect(result.events[0]?.text).toBe('在界面放回排队');
  });

  it('用户能重新打开刚取消的件，回到排队并清掉取消原因', () => {
    const center = createCenter();
    const id = published(center);
    expect(cancel(center, user, { taskId: id, reason: '在界面取消' }, NOW).error).toBe('');
    expect(center.tasks.get(id)?.status).toBe('cancelled');
    const result = reopen(center, user, { taskId: id }, NOW + 1);
    expect(result.error).toBe('');
    expect(center.tasks.get(id)?.status).toBe('open');
    expect(center.tasks.get(id)?.cancelReason).toBe('');
    expect(result.events[0]).toMatchObject({
      actor: 'user',
      kind: 'reopened',
      text: '在界面重新打开',
    });
  });
});

describe('任务中心：排队原因按种类给', () => {
  it('暂停时等依赖的件还是 dependency：refs 带前一件标题，blockedReason 回等依赖的真原因', () => {
    const center = createCenter();
    const first = published(center, { title: '改登录页', writeScope: ['a'] });
    const second = published(center, {
      title: '改注册页',
      writeScope: ['b'],
      dependsOn: [first],
    });
    expect(setPaused(center, user, true, NOW).ok).toBe(true);
    const view = viewCenter(center, NOW).tasks.find((task) => task.id === second);
    // 暂停压不住真实的等依赖。
    expect(view?.blockedKind).toBe('dependency');
    expect(view?.blockedRefs).toEqual([{ id: first, title: '改登录页' }]);
    // 暂停盖不住真原因：拼好的那句和领取判断都回等依赖。
    expect(view?.blocked).toContain(first);
    expect(blockedReason(center, center.tasks.get(second)!, 'feng')).toContain(first);
  });

  it('文件被占的件回 scope，refs 带占着的那件', () => {
    const center = createCenter();
    const first = published(center, { title: '改登录按钮', writeScope: ['src/login'] });
    const clash = published(center, { title: '改登录样式', writeScope: ['src/login/Button.tsx'] });
    expect(claimFor(center, 'feng', 's1').task?.id).toBe(first);
    const view = viewCenter(center, NOW).tasks.find((task) => task.id === clash);
    expect(view?.blockedKind).toBe('scope');
    expect(view?.blockedRefs).toEqual([{ id: first, title: '改登录按钮' }]);
    expect(view?.blocked).toContain('文件被');
  });

  it('什么都不卡的件回空种类空列表；不排队的也给空', () => {
    const center = createCenter();
    const id = published(center);
    const open = viewCenter(center, NOW).tasks.find((task) => task.id === id);
    expect(open?.blockedKind).toBe('');
    expect(open?.blockedRefs).toEqual([]);
    // 领走了不在排队：同样给空，别拿旧的种类糊住。
    expect(claimFor(center, 'feng').task?.id).toBe(id);
    const claimed = viewCenter(center, NOW).tasks.find((task) => task.id === id);
    expect(claimed?.status).toBe('claimed');
    expect(claimed?.blockedKind).toBe('');
    expect(claimed?.blockedRefs).toEqual([]);
  });
});

describe('任务中心：看门狗预警与上级处置', () => {
  const executorWatch = { role: 'executor', memberId: 'feng', sessionId: 'feng-s1' } as const;

  function claimedWatch(): { center: Center; id: string } {
    const center = createCenter();
    const id = published(center);
    expect(claim(center, dispatcher, { memberId: 'feng', sessionId: 'feng-s1' }, NOW).ok).toBe(
      true,
    );
    return { center, id };
  }

  it('watchAlert 只写结构化预警和事件，不改状态也不清领取记录', () => {
    const { center, id } = claimedWatch();
    const result = watchAlert(
      center,
      executorWatch,
      {
        taskId: id,
        kind: 'verify_timeout',
        reason: 'verify_timeout',
        detail: '验收超时，命令还在跑',
        elapsedMs: 60_000,
        tailOutput: '末尾几行',
      },
      NOW + 1,
    );
    expect(result.ok).toBe(true);
    expect(result.events.map((item) => item.kind)).toEqual(['watch_alert']);
    expect(result.events[0]).toMatchObject({ requiresSupervisor: true, autoKilled: false });
    expect(result.events[0]?.text).toContain('验收超时');
    const task = center.tasks.get(id);
    expect(task?.status).toBe('claimed');
    expect(task?.claim).not.toBeNull();
    expect(task?.claim?.watchAlert).toMatchObject({
      kind: 'verify_timeout',
      reason: 'verify_timeout',
      detail: '验收超时，命令还在跑',
      since: NOW + 1,
      notifiedAt: NOW + 1,
      repeatCount: 1,
      snoozeUntil: NOW + 1 + WATCH_ALERT_REPEAT_MS,
    });
  });

  it('watchDecision continue 只顺延预警，不改状态、不替成员续租', () => {
    const { center, id } = claimedWatch();
    watchAlert(
      center,
      executorWatch,
      { taskId: id, kind: 'hung', reason: 'heartbeat_90s' },
      NOW + 1,
    );
    const before = center.tasks.get(id)?.claim?.leaseUntil;
    const result = watchDecision(
      center,
      scheduler,
      { taskId: id, decision: 'continue', extendMs: 2 * 60_000, reason: '还在跑' },
      NOW + 2,
    );
    expect(result.ok).toBe(true);
    expect(result.events.map((item) => item.kind)).toEqual(['watch_decision']);
    const alert = center.tasks.get(id)?.claim?.watchAlert;
    expect(alert).toMatchObject({ notifiedAt: NOW + 2, snoozeUntil: NOW + 2 + 2 * 60_000 });
    expect(center.tasks.get(id)?.claim?.leaseUntil).toBe(before);
    expect(center.tasks.get(id)?.status).toBe('claimed');
  });

  it('停命令、停会话写递增指令；心跳带出指令，ackCommandSeq 才清', () => {
    const { center, id } = claimedWatch();
    const first = watchDecision(
      center,
      scheduler,
      { taskId: id, decision: 'stop_command', guidance: '停掉当前命令' },
      NOW + 3,
    );
    expect(first.events.map((item) => item.kind)).toEqual(['watch_decision']);
    expect(center.tasks.get(id)?.claim?.watchCommand).toEqual({
      seq: 1,
      action: 'stop_command',
      guidance: '停掉当前命令',
      issuedAt: NOW + 3,
    });
    const beat = heartbeat(center, executorWatch, { taskId: id }, NOW + 4);
    expect(beat.watchCommand).toMatchObject({ seq: 1, action: 'stop_command' });

    watchDecision(
      center,
      scheduler,
      { taskId: id, decision: 'stop_session', guidance: '收掉会话', requeue: true },
      NOW + 5,
    );
    expect(center.tasks.get(id)?.claim?.watchCommand).toMatchObject({
      seq: 2,
      action: 'stop_session',
      requeue: true,
    });
    const ack = heartbeat(center, executorWatch, { taskId: id, ackCommandSeq: 2 }, NOW + 6);
    expect(ack.watchCommand).toBe(null);
    expect(center.tasks.get(id)?.claim?.watchCommand).toBeUndefined();
  });

  it('真进展清旧预警，但不误清还没 ack 的指令', () => {
    const { center, id } = claimedWatch();
    watchAlert(
      center,
      executorWatch,
      { taskId: id, kind: 'hung', reason: 'heartbeat_90s' },
      NOW + 7,
    );
    watchDecision(
      center,
      scheduler,
      { taskId: id, decision: 'stop_command', guidance: '还没消费' },
      NOW + 8,
    );
    heartbeat(center, executorWatch, { taskId: id, activity: true }, NOW + 9);
    expect(center.tasks.get(id)?.claim?.watchAlert).toBeUndefined();
    expect(center.tasks.get(id)?.claim?.watchCommand).toMatchObject({
      seq: 1,
      action: 'stop_command',
    });
  });
});
