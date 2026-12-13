import { describe, expect, it } from 'vitest';
import { scopesOverlap } from '../../plugins/task-board/center.mjs';

const REPO = 'D:/仓库';

describe('任务中心：写范围绝对/相对路径判撞', () => {
  it('同一目录下绝对路径和相对路径判为重叠', () => {
    expect(
      scopesOverlap(
        { repoPath: REPO, writeScope: ['D:/仓库/src/login'] },
        { repoPath: REPO, writeScope: ['src/login'] },
      ),
    ).toBe(true);
  });

  it('相邻目录 src/login 与 src/login2 不撞', () => {
    expect(
      scopesOverlap(
        { repoPath: REPO, writeScope: ['src/login'] },
        { repoPath: REPO, writeScope: ['src/login2'] },
      ),
    ).toBe(false);
  });

  it('大小写、正反斜杠不同判撞', () => {
    expect(
      scopesOverlap(
        { repoPath: REPO, writeScope: ['src\\Login'] },
        { repoPath: REPO, writeScope: ['SRC/login'] },
      ),
    ).toBe(true);
  });

  it('目录包含文件判撞', () => {
    expect(
      scopesOverlap(
        { repoPath: REPO, writeScope: ['src/login'] },
        { repoPath: REPO, writeScope: ['src/login/Button.tsx'] },
      ),
    ).toBe(true);
  });
});
