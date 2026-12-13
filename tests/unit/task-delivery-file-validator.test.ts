import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createTaskDeliveryFileValidator } from '../../apps/shell/src/task-delivery-file-validator';

const workspace = 'D:/repo/项目';

function setup(
  overrides: {
    files?: readonly string[];
    workspace?: string;
    links?: ReadonlySet<string>;
    realpaths?: Record<string, string>;
  } = {},
) {
  const links = overrides.links ?? new Set<string>();
  const realpaths = overrides.realpaths ?? {};
  const manifest = vi.fn((taskId: string) =>
    Promise.resolve(
      taskId === 't1'
        ? { workspace: overrides.workspace ?? workspace, files: overrides.files ?? ['src/a.ts'] }
        : null,
    ),
  );
  const validate = createTaskDeliveryFileValidator({
    manifest,
    lstat: (path: string) => Promise.resolve({ isSymbolicLink: () => links.has(path) }),
    realpath: (path: string) => Promise.resolve(realpaths[path] ?? path),
  });
  return { validate, manifest };
}

describe('任务交付文件校验器', () => {
  it('清单里的「任务编号:相对路径」回真实绝对路径', async () => {
    const { validate, manifest } = setup({
      realpaths: {
        [resolve(workspace)]: resolve('D:/REAL/项目'),
        [resolve(workspace, 'src/a.ts')]: resolve('D:/REAL/项目', 'src/a.ts'),
      },
    });
    await expect(validate('t1:src/a.ts')).resolves.toBe(resolve('D:/REAL/项目', 'src/a.ts'));
    expect(manifest).toHaveBeenCalledWith('t1');
  });

  it('没清单、不在清单里、不是相对标识都拒绝', async () => {
    const { validate } = setup();
    await expect(validate('t2:src/a.ts')).rejects.toThrow('没有交付清单');
    await expect(validate('t1:src/other.ts')).rejects.toThrow('不在');
    await expect(validate('src/a.ts')).rejects.toThrow('任务编号');
    await expect(validate('t1:')).rejects.toThrow('任务编号');
  });

  it('绝对位置、符号链接和跑出工作目录的真实路径都拒绝', async () => {
    const absolute = setup();
    await expect(absolute.validate('t1:D:/其他/a.ts')).rejects.toThrow('不在');
    const linked = setup({ links: new Set([resolve(workspace, 'src/a.ts')]) });
    await expect(linked.validate('t1:src/a.ts')).rejects.toThrow('符号链接');
    const escaped = setup({
      realpaths: { [resolve(workspace, 'src/a.ts')]: 'D:/别处/a.ts' },
    });
    await expect(escaped.validate('t1:src/a.ts')).rejects.toThrow('工作目录');
  });

  it('工作目录不是绝对路径也拒绝', async () => {
    const { validate } = setup({ workspace: '相对目录' });
    await expect(validate('t1:src/a.ts')).rejects.toThrow('绝对路径');
  });
});
