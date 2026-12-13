import { createHash } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { WorktreeRecord } from '../../packages/contracts/src/index';
import {
  createWorktreeStore,
  openStore,
  type Store,
  type WorktreeUndoRecord,
} from '../../packages/store/src/index';
import { removeTempDirSync } from './helpers/remove-temp-dir';

const root = fileURLToPath(new URL('../../', import.meta.url));
const migrationsDir = join(root, 'packages/store/migrations');
const temporaryDirs: string[] = [];
const openedStores: Store[] = [];

const { markUndoneWithRetry } = await import('../../plugins/worktrees/server/index.mjs');

function sha(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function makeStore() {
  const scratch = mkdtempSync(join(tmpdir(), 'pa-undo-consistency-'));
  temporaryDirs.push(scratch);
  const store = openStore(join(scratch, 'settings.db'), migrationsDir);
  openedStores.push(store);
  return { store, worktrees: createWorktreeStore(store) };
}

afterEach(() => {
  for (const store of openedStores.splice(0)) {
    store.close();
  }
  for (const dir of temporaryDirs.splice(0)) {
    removeTempDirSync(dir);
  }
});

function record(overrides: Partial<WorktreeRecord> = {}): WorktreeRecord {
  return {
    id: 'wt-1',
    taskId: 't-1',
    memberId: 'coder',
    repoPath: join(tmpdir(), 'pa-undo-consistency-repo'),
    worktreePath: join(tmpdir(), 'pa-undo-consistency-copy'),
    branch: 'pa/t-1',
    baseRef: 'HEAD',
    allowedPaths: ['src/**'],
    status: 'active',
    createdAt: 1,
    mergedCommit: null,
    preMergeHead: null,
    mergedAt: null,
    undoDeadline: null,
    ...overrides,
  };
}

function undoEntry(overrides: Partial<WorktreeUndoRecord> = {}): WorktreeUndoRecord {
  const beforeText = '撤回前的内容';
  const afterText = '风刚写进去的内容';
  return {
    id: 'u-1',
    worktreeId: 'wt-1',
    taskId: 't-1',
    memberId: 'coder',
    path: join(tmpdir(), 'pa-undo-consistency-copy', 'src', 'app.ts'),
    relativePath: 'src/app.ts',
    kind: 'overwrite',
    risk: 'danger',
    state: 'available',
    reason: '',
    beforeText,
    afterText,
    beforeHash: sha(beforeText),
    afterHash: sha(afterText),
    createdAt: 10,
    deadline: Date.now() + 60 * 60 * 1000,
    undoneAt: null,
    ...overrides,
  };
}

describe('撤回记录与文件一致性', () => {
  it('updateUndo 第一次抛错时重试，最终状态是 undone', () => {
    const { worktrees } = makeStore();
    worktrees.insert(record());
    worktrees.insertUndo(undoEntry());

    const realUpdateUndo = worktrees.updateUndo.bind(worktrees);
    let calls = 0;
    const flakyStore = {
      updateUndo: (id: string, update: Parameters<typeof realUpdateUndo>[1]) => {
        calls += 1;
        if (calls === 1) {
          throw new Error('第一次写状态失败');
        }
        return realUpdateUndo(id, update);
      },
    };

    markUndoneWithRetry(flakyStore, 'u-1');

    expect(calls).toBe(2);
    expect(worktrees.getUndo('u-1')?.state).toBe('undone');
  });

  it('恢复点批量标 undone 用一条语句完成，不逐条调用 updateUndo', () => {
    const { worktrees } = makeStore();
    worktrees.insert(record());
    worktrees.insertUndo(undoEntry({ id: 'u-new', createdAt: 20 }));
    worktrees.insertUndo(undoEntry({ id: 'u-equal', createdAt: 10 }));
    worktrees.insertUndo(undoEntry({ id: 'u-old', createdAt: 9 }));
    worktrees.insertUndo(undoEntry({ id: 'u-merged', createdAt: 30, state: 'merged' }));

    Object.defineProperty(worktrees, 'updateUndo', {
      value: () => {
        throw new Error('不应逐条调用 updateUndo');
      },
      configurable: true,
    });

    const changed = worktrees.markUndoneByWorktreeSince('wt-1', 10, {
      state: 'undone',
      reason: '已回到恢复点',
      undoneAt: 100,
    });

    expect(changed).toBe(1);
    expect(worktrees.getUndo('u-new')?.state).toBe('undone');
    expect(worktrees.getUndo('u-equal')?.state).toBe('available');
    expect(worktrees.getUndo('u-old')?.state).toBe('available');
    expect(worktrees.getUndo('u-merged')?.state).toBe('merged');
  });
});
