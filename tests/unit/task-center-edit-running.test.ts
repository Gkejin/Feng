import { describe, expect, it } from 'vitest';
import {
  claim,
  createCenter,
  edit,
  publish,
  snapshotOf,
  submit,
} from '../../plugins/task-board/center.mjs';

const scheduler = { role: 'scheduler', memberId: 'main-brain' } as const;
const dispatcher = { role: 'dispatcher' } as const;
const NOW = 1_000_000;
const VERIFY = 'npx vitest run src/login';

function leaf(extra: Record<string, unknown> = {}) {
  return {
    title: '改登录页',
    goal: '登录按钮点了有反应',
    repoPath: 'D:/仓库',
    writeScope: ['src/login'],
    steps: ['改 src/login/Button.tsx 的点击处理', '跑单测'],
    verify: VERIFY,
    ...extra,
  };
}

function published(center: ReturnType<typeof createCenter>, extra: Record<string, unknown> = {}) {
  const result = publish(center, scheduler, leaf(extra), NOW);
  expect(result.error).toBe('');
  return result.task!.id;
}

function claimIt(center: ReturnType<typeof createCenter>, taskId: string) {
  const result = claim(center, dispatcher, { taskId, memberId: 'feng', sessionId: 'feng-s1' }, NOW);
  expect(result.error).toBe('');
}

describe('任务中心：开工后改卡和改了又改回去的交回', () => {
  it('进行中、待验收的件只加依赖：当场拒绝，版本号和卡都不动', () => {
    const center = createCenter();
    const id = published(center);
    const dep = published(center, { title: '先做依赖', writeScope: ['src/dep'] });
    claimIt(center, id);

    const bad = edit(
      center,
      scheduler,
      { taskId: id, changes: { dependsOn: [dep] }, note: '补个依赖' },
      NOW + 10,
    );
    expect(bad.ok).toBe(false);
    expect(bad.error).toBe('这件已经开工，依赖是开工前的条件，加了也没用');
    expect(bad.events).toHaveLength(0);
    expect(center.tasks.get(id)).toMatchObject({ version: 1, dependsOn: [] });
    expect(center.tasks.get(id)!.claim?.version).toBe(1);

    expect(
      submit(center, dispatcher, { taskId: id, changedFiles: ['src/login/a.ts'] }, NOW + 20).ok,
    ).toBe(true);
    const badAgain = edit(
      center,
      scheduler,
      { taskId: id, changes: { dependsOn: [dep] }, note: '验收前再补依赖' },
      NOW + 30,
    );
    expect(badAgain.error).toBe('这件已经开工，依赖是开工前的条件，加了也没用');
    expect(center.tasks.get(id)).toMatchObject({ status: 'submitted', version: 1, dependsOn: [] });
  });

  it('改了又改回去：指纹和领取时一样，交回照当前版本收下', () => {
    const center = createCenter();
    const id = published(center);
    claimIt(center, id);
    const fingerprint = center.tasks.get(id)!.claim!.fingerprint!;
    expect(fingerprint).not.toBe('');
    // 指纹随存档走：重读后领取记录里还在，交回才认得出改过又改回去。
    expect(snapshotOf(center).tasks.find((task) => task.id === id)?.claim?.fingerprint).toBe(
      fingerprint,
    );
    expect(createCenter(snapshotOf(center)).tasks.get(id)!.claim?.fingerprint).toBe(fingerprint);

    expect(
      edit(
        center,
        scheduler,
        { taskId: id, changes: { verify: '改成跑端到端' }, note: '加端到端验收' },
        NOW + 10,
      ).error,
    ).toBe('');
    expect(
      edit(
        center,
        scheduler,
        { taskId: id, changes: { verify: VERIFY }, note: '改回原来的验收' },
        NOW + 20,
      ).error,
    ).toBe('');
    expect(center.tasks.get(id)?.version).toBe(3);

    const result = submit(
      center,
      dispatcher,
      { taskId: id, changedFiles: ['src/login/a.ts'] },
      NOW + 30,
    );
    expect(result.error).toBe('');
    expect(result.ok).toBe(true);
    expect(result.returned).not.toBe(true);
    expect(result.events.map((item) => item.kind)).toContain('submitted');
    expect(result.events.map((item) => item.kind)).not.toContain('returned_stale');
    expect(center.tasks.get(id)).toMatchObject({
      status: 'submitted',
      claim: { version: 3 },
      submission: { version: 3 },
    });
  });

  it('开工后只改补充，交回照旧按新版退回', () => {
    const center = createCenter();
    const id = published(center);
    claimIt(center, id);
    expect(center.tasks.get(id)!.claim!.fingerprint).not.toBe('');

    expect(
      edit(
        center,
        scheduler,
        { taskId: id, changes: { notes: '别碰 src/login/Button.tsx' }, note: '补一句别碰的地方' },
        NOW + 10,
      ).error,
    ).toBe('');
    expect(center.tasks.get(id)?.version).toBe(2);

    const stale = submit(
      center,
      dispatcher,
      { taskId: id, changedFiles: ['src/login/a.ts'] },
      NOW + 20,
    );
    expect(stale.ok).toBe(false);
    expect(stale.returned).toBe(true);
    expect(stale.error).toContain('照新版本补做再交');
    expect(stale.error).toContain('补一句别碰的地方');
    expect(stale.events.map((item) => item.kind)).toContain('returned_stale');
    expect(center.tasks.get(id)).toMatchObject({ status: 'claimed', version: 2 });

    // 什么情况停下交回（stopWhen）一样改成员的做法，也在指纹里：只改它，交回同样按新版退回。
    const id2 = published(center, {
      title: '第二件',
      writeScope: ['src/other'],
      steps: ['改 src/other/A.ts', '跑单测'],
    });
    const claimed2 = claim(
      center,
      dispatcher,
      { taskId: id2, memberId: 'feng2', sessionId: 'feng-s2' },
      NOW + 30,
    );
    expect(claimed2.error).toBe('');
    expect(
      edit(
        center,
        scheduler,
        {
          taskId: id2,
          changes: { stopWhen: '装不上依赖就停下报卡住' },
          note: '补一句什么情况停下',
        },
        NOW + 30,
      ).error,
    ).toBe('');
    const stale2 = submit(
      center,
      dispatcher,
      { taskId: id2, changedFiles: ['src/login/b.ts'] },
      NOW + 40,
    );
    expect(stale2.ok).toBe(false);
    expect(stale2.returned).toBe(true);
    expect(stale2.error).toContain('照新版本补做再交');
    expect(stale2.events.map((item) => item.kind)).toContain('returned_stale');
  });

  it('真改了步骤：交回照旧按新版本退回', () => {
    const center = createCenter();
    const id = published(center);
    claimIt(center, id);
    expect(
      edit(
        center,
        scheduler,
        {
          taskId: id,
          changes: { steps: ['改 src/login/Button.tsx 的点击处理', '跑单测', '补一份文档'] },
          note: '多补一份文档',
        },
        NOW + 10,
      ).error,
    ).toBe('');

    const stale = submit(
      center,
      dispatcher,
      { taskId: id, changedFiles: ['src/login/a.ts'] },
      NOW + 20,
    );
    expect(stale.ok).toBe(false);
    expect(stale.returned).toBe(true);
    expect(stale.error).toContain('照新版本补做再交');
    expect(stale.error).toContain('多补一份文档');
    expect(stale.events.map((item) => item.kind)).toContain('returned_stale');
    expect(center.tasks.get(id)).toMatchObject({ status: 'claimed', version: 2 });
  });
});
