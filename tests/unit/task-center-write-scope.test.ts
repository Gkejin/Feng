import { describe, expect, it } from 'vitest';
import {
  createCenter,
  edit,
  publish,
  snapshotOf,
  type Center,
} from '../../plugins/task-board/center.mjs';

const scheduler = { role: 'scheduler', memberId: 'main-brain' } as const;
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

describe('任务中心：写范围不许整段共享目录', () => {
  it('发布时写整段共享目录退回，报「写到具体文件」', () => {
    const center = createCenter();
    for (const scope of ['tests', 'tests/unit', 'docs', 'docs/代码结构']) {
      const result = publish(center, scheduler, leaf({ writeScope: [scope] }), NOW);
      expect(result.ok).toBe(false);
      expect(result.error).toContain('写到具体文件');
      expect(result.error).toContain(scope);
    }
    expect(center.tasks.size).toBe(0);
  });

  it('写到具体文件或具体目录放行；路径归一后照常判', () => {
    const center = createCenter();
    expect(published(center, { writeScope: ['docs/说明.md'] })).toBeTruthy();
    expect(published(center, { writeScope: ['tests/unit/task-center.test.ts'] })).toBeTruthy();
    expect(published(center, { writeScope: ['./docs/说明.md/'] })).toBeTruthy();
    expect(published(center, { writeScope: ['src/login'] })).toBeTruthy();
  });

  it('container、readOnly、fromDispatch 的件不拦整段共享目录', () => {
    const center = createCenter();
    expect(
      publish(center, scheduler, leaf({ writeScope: ['docs'], container: true }), NOW).ok,
    ).toBe(true);
    expect(publish(center, scheduler, leaf({ writeScope: ['docs'], readOnly: true }), NOW).ok).toBe(
      true,
    );
    expect(
      publish(center, scheduler, leaf({ writeScope: ['docs'], fromDispatch: true }), NOW).ok,
    ).toBe(true);
  });

  it('绝对路径按 repoPath 转相对后再判', () => {
    const center = createCenter();
    const blocked = publish(
      center,
      scheduler,
      leaf({ repoPath: 'D:/仓库', writeScope: ['D:/仓库/docs'] }),
      NOW,
    );
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toContain('写到具体文件');
    expect(
      publish(
        center,
        scheduler,
        leaf({ repoPath: 'D:/仓库', writeScope: ['D:/仓库/docs/说明.md'] }),
        NOW,
      ).ok,
    ).toBe(true);
  });

  it('改任务时把写范围改成整段共享目录退回，版本不动', () => {
    const center = createCenter();
    const id = published(center);
    const before = center.tasks.get(id)!.version;
    const result = edit(
      center,
      scheduler,
      { taskId: id, changes: { writeScope: ['docs'] }, note: '收窄范围' },
      NOW,
    );
    expect(result.ok).toBe(false);
    expect(result.error).toContain('写到具体文件');
    expect(center.tasks.get(id)!.version).toBe(before);
  });

  it('没改写范围时放过老存档里的整段共享目录', () => {
    const center = createCenter();
    const id = published(center);
    const snap = snapshotOf(center);
    snap.tasks.find((task) => task.id === id)!.writeScope = ['docs'];
    // 老存档：只改标题，不碰写范围，照常放行。
    const old = createCenter(snap);
    const result = edit(
      old,
      scheduler,
      { taskId: id, changes: { title: '新标题' }, note: '只改标题' },
      NOW,
    );
    expect(result.ok).toBe(true);
    expect(old.tasks.get(id)!.title).toBe('新标题');
    expect(old.tasks.get(id)!.writeScope).toEqual(['docs']);
    // 老存档里顺手把范围改成具体文件：放行。
    expect(
      edit(
        old,
        scheduler,
        { taskId: id, changes: { writeScope: ['docs/说明.md'] }, note: '改范围' },
        NOW,
      ).ok,
    ).toBe(true);
  });
});

describe('任务中心：改任务没写 changes 不空加版本号', () => {
  it('changes 不是对象、或是对象但不含任何合法键时失败，版本不动', () => {
    const center = createCenter();
    const id = published(center);
    const before = center.tasks.get(id)!.version;
    for (const changes of [undefined, null, {}, { write_scope: ['docs'] }]) {
      const result = edit(center, scheduler, { taskId: id, changes, note: '想改一下' }, NOW);
      expect(result.ok).toBe(false);
      expect(result.error).toContain('没写要改什么');
      expect(center.tasks.get(id)!.version).toBe(before);
    }
  });

  it('有合法键照常改、版本加一', () => {
    const center = createCenter();
    const id = published(center);
    const before = center.tasks.get(id)!.version;
    const result = edit(
      center,
      scheduler,
      { taskId: id, changes: { title: '改过的标题' }, note: '改标题' },
      NOW,
    );
    expect(result.ok).toBe(true);
    expect(center.tasks.get(id)!.title).toBe('改过的标题');
    expect(center.tasks.get(id)!.version).toBe(before + 1);
  });
});
