import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createTaskDeliveryFileValidator } from '../../apps/shell/src/task-delivery-files';

const workspace = resolve('工作目录/任务一');
const file = join(workspace, 'src/交付.ts');
const manifest = { workspace, files: ['src/交付.ts'] };

function validator(files = manifest.files, actual = file, symbolicLink = false) {
  return createTaskDeliveryFileValidator({
    manifest: vi.fn(() => Promise.resolve({ workspace, files })),
    realpath: vi.fn((path: string) => Promise.resolve(path === workspace ? workspace : actual)),
    lstat: vi.fn(() => Promise.resolve({ isSymbolicLink: () => symbolicLink })),
  });
}

describe('任务交付受控文件校验', () => {
  it('清单外的文件被拒', async () => {
    await expect(validator()('任务一:src/秘密.ts')).rejects.toThrow('不在这件活的交付清单');
  });

  it('拼出来跑出工作目录的路径被拒', async () => {
    await expect(validator(['../外面.ts'])('任务一:../外面.ts')).rejects.toThrow(
      '不在任务工作目录',
    );
    const escaped = validator(manifest.files, resolve('外面.ts'));
    await expect(escaped('任务一:src/交付.ts')).rejects.toThrow('不在这件活的工作目录');
  });

  it('符号链接被拒', async () => {
    await expect(validator(manifest.files, file, true)('任务一:src/交付.ts')).rejects.toThrow(
      '符号链接',
    );
  });

  it('清单里的文件放行，并先向任务中心要清单', async () => {
    const load = vi.fn(() => Promise.resolve(manifest));
    const check = createTaskDeliveryFileValidator({
      manifest: load,
      realpath: (path: string) => Promise.resolve(path === workspace ? workspace : file),
      lstat: () => Promise.resolve({ isSymbolicLink: () => false }),
    });
    await expect(check('任务一:src/交付.ts')).resolves.toBe(file);
    expect(load).toHaveBeenCalledWith('任务一');
  });

  it('没有清单或文件读不了时说明原因', async () => {
    const missing = createTaskDeliveryFileValidator({ manifest: () => Promise.resolve(null) });
    await expect(missing('任务一:src/交付.ts')).rejects.toThrow('没有交付清单');
    const unreadable = createTaskDeliveryFileValidator({
      manifest: () => Promise.resolve(manifest),
      lstat: () => Promise.reject(new Error('read failed')),
    });
    await expect(unreadable('任务一:src/交付.ts')).rejects.toThrow('不存在或读不了');
  });
});
