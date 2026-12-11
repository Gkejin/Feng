import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  centerResultOf,
  createTaskDeliveryFileValidator,
  findTaskOf,
  manifestOfTask,
  taskDeliveryManifestOf,
  type TaskDeliveryCenter,
} from '../../apps/shell/src/task-delivery-file-validator';

/** 造一件已通过（或没产物）的任务：字段按任务中心的形状给齐。 */
function task(id: string, files: string[] = [], workspace = 'D:/repo/项目') {
  return {
    id,
    status: 'accepted',
    finishedAt: 1_700_000_100_000,
    updatedAt: 1_700_000_100_000,
    repoPath: workspace,
    submission: {
      changedFiles: files,
      artifacts: [],
    },
  };
}

/** 可用的假 center：lookup 按编号回（含已结束件），finishedPage 按页回已结束件。 */
function fakeCenter(tasks: readonly Record<string, unknown>[], pageSize = 200): TaskDeliveryCenter {
  return {
    lookup: vi.fn((ids: readonly string[]) =>
      tasks.filter((task) => ids.includes(task['id'] as string)),
    ),
    finishedPage: vi.fn((page: number) => ({
      total: tasks.length,
      tasks: tasks.slice((page - 1) * pageSize, page * pageSize),
    })),
  };
}

describe('任务交付清单从已通过的任务里取', () => {
  it('lookup 查到已通过的件时拿到清单，产物路径在清单里', async () => {
    const center = fakeCenter([task('t-report-a', ['docs/导航.md', 'out/导航图.md'])]);
    const manifest = await taskDeliveryManifestOf('t-report-a', center);
    expect(center.lookup).toHaveBeenCalledWith(['t-report-a']);
    expect(center.finishedPage).not.toHaveBeenCalled();
    expect(manifest?.workspace).toBe('D:/repo/项目');
    expect(manifest?.files).toEqual(['docs/导航.md', 'out/导航图.md']);
  });

  it('没有产物的件仍交出清单，文件校验器仍按清单逐件报缺失', async () => {
    const center = fakeCenter([task('t-report-b', ['docs/路由.md'])]);
    const manifest = await taskDeliveryManifestOf('t-report-b', center);
    expect(manifest?.files).toEqual(['docs/路由.md']);
    expect(manifest?.files).not.toContain('out/不存在.md');
    expect(await taskDeliveryManifestOf('t-unknown', center)).toBeNull();

    const root = mkdtempSync(join(tmpdir(), 'pa-delivery-'));
    try {
      mkdirSync(join(root, 'docs'));
      writeFileSync(join(root, 'docs', '路由.md'), '# 路由\n', 'utf8');
      const validate = createTaskDeliveryFileValidator({
        manifest: (id) =>
          Promise.resolve(id === 't-report-b' ? { ...manifest!, workspace: root } : null),
      });
      await expect(validate('t-report-b:docs/路由.md')).resolves.toContain('路由.md');
      await expect(validate('t-report-b:out/不存在.md')).rejects.toThrow('不在');
      await expect(validate('t-unknown:docs/路由.md')).rejects.toThrow('没有交付清单');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('lookup 没查到时翻已结束件的页，翻过 512 条仍能找到', async () => {
    const wanted = task('t-late', ['out/压轴.md']);
    const earlier = Array.from({ length: 512 }, (_, index) => task(`t${index}`));
    const center: TaskDeliveryCenter = {
      lookup: () => [],
      finishedPage: (page: number) => {
        const size = 200;
        const all = [...earlier, wanted];
        return {
          total: all.length,
          tasks: all.slice((page - 1) * size, page * size),
        };
      },
    };
    const found = await findTaskOf('t-late', center);
    expect(found?.['id']).toBe('t-late');
    const manifest = manifestOfTask(found!);
    expect(manifest.files).toEqual(['out/压轴.md']);
    expect(isAbsolute(manifest.workspace)).toBe(true);
  });

  it('按请求号认领 center.results 里的回执，lastResult 被别的命令换掉也算准', () => {
    const state = {
      center: {
        results: {
          'delivery-lookup-1': { requestId: 'delivery-lookup-1', ok: true, tasks: [task('t1')] },
        },
        lastResult: { requestId: '别的命令', ok: true, tasks: [] },
      },
    };
    expect(centerResultOf(state, 'delivery-lookup-1')?.['tasks']).toEqual([task('t1')]);
    expect(centerResultOf(state, '没发的请求')).toBeNull();
  });

  it('清单拼装把产物路径也算进去，workspace 取 workspace.path 再取 repoPath', () => {
    const withWorkspace = manifestOfTask({
      ...task('t1', ['a.md']),
      workspace: { path: 'D:/其他' },
      submission: { changedFiles: ['a.md'], artifacts: [{ path: 'out/b.md' }] },
    });
    expect(withWorkspace.workspace).toBe('D:/其他');
    expect(withWorkspace.files).toEqual(['a.md', 'out/b.md']);
  });
});
