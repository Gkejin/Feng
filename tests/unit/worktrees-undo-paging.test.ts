// 覆盖：plugins/worktrees、packages/store
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  WORKTREES_COMMAND_EVENT,
  WORKTREES_STATE_EVENT,
  type WorktreeCheckpointItem,
  type WorktreeUndoItem,
} from '../../packages/contracts/src/index';
import {
  createWorktreeStore,
  openStore,
  type Store,
  type WorktreeUndoRecord,
} from '../../packages/store/src/index';
import { removeTempDirSync } from './helpers/remove-temp-dir';

const { default: applyWorktreesPlugin, UNDO_PAGE_SIZE } =
  await import('../../plugins/worktrees/server/index.mjs');
const { CHECKPOINT_RECORD_MARKER } = await import('../../plugins/worktrees/undo.mjs');

const root = fileURLToPath(new URL('../../', import.meta.url));
const migrationsDir = join(root, 'packages/store/migrations');
const temporaryDirs: string[] = [];
const openedStores: Store[] = [];

const controlledFs = {
  mkdir: (path: string) => {
    mkdirSync(path, { recursive: true });
    return Promise.resolve();
  },
  exists: (path: string) => Promise.resolve(existsSync(path)),
  remove: (path: string) => {
    rmSync(path, { recursive: true, force: true });
    return Promise.resolve();
  },
  realpath: (path: string) => Promise.resolve(realpathSync.native(path)),
  linkDirectory: (path: string, target: string) => {
    mkdirSync(dirname(path), { recursive: true });
    symlinkSync(target, path, process.platform === 'win32' ? 'junction' : 'dir');
    return Promise.resolve();
  },
};

// 这份用例不碰真 git：没有登记行，插件的启动对账什么也不会做。
const controlledExec = {
  run: () => Promise.resolve({ code: 0, stdout: '', stderr: '', timedOut: false }),
};

afterEach(() => {
  for (const store of openedStores.splice(0)) {
    store.close();
  }
  for (const dir of temporaryDirs.splice(0)) {
    removeTempDirSync(dir);
  }
});

function makeStore() {
  const scratch = mkdtempSync(join(tmpdir(), 'pa-undo-paging-'));
  temporaryDirs.push(scratch);
  const store = openStore(join(scratch, 'settings.db'), migrationsDir);
  openedStores.push(store);
  return createWorktreeStore(store);
}

function makeDataDir() {
  const scratch = mkdtempSync(join(tmpdir(), 'pa-undo-paging-data-'));
  temporaryDirs.push(scratch);
  const dataDir = join(scratch, 'data');
  mkdirSync(dataDir, { recursive: true });
  return dataDir;
}

function sha(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function undoEntry(index: number, createdAt = 1000 + index): WorktreeUndoRecord {
  const beforeText = `第 ${index} 次写入前的内容`;
  const afterText = `第 ${index} 次写入后的内容`;
  return {
    id: `u-${String(index).padStart(3, '0')}`,
    worktreeId: 'wt-1',
    taskId: 't-1',
    memberId: 'coder',
    path: join(tmpdir(), 'pa-undo-paging-copy', 'src', `file-${index}.ts`),
    relativePath: `src/file-${index}.ts`,
    kind: 'overwrite',
    risk: 'danger',
    state: 'available',
    reason: '',
    beforeText,
    afterText,
    beforeHash: sha(beforeText),
    afterHash: sha(afterText),
    createdAt,
    deadline: Date.now() + 60 * 60 * 1000,
    undoneAt: null,
  };
}

/** 照插件 createCheckpointRecord 的写法造恢复点：哨兵在 relative_path，快照元数据在 beforeText。 */
function checkpointEntry(index: number, createdAt: number): WorktreeUndoRecord {
  const tree = sha(`恢复点 ${index} 的树`);
  return {
    ...undoEntry(index),
    id: `c-${String(index).padStart(3, '0')}`,
    relativePath: CHECKPOINT_RECORD_MARKER,
    beforeText: JSON.stringify({ tree, tool: 'write', label: `第 ${index} 次写入前恢复点` }),
    afterText: tree,
    beforeHash: null,
    afterHash: sha(tree),
    createdAt,
  };
}

interface StateView {
  readonly op: string;
  readonly errors: readonly string[];
  readonly undoHistory: readonly WorktreeUndoItem[];
  readonly checkpoints?: readonly WorktreeCheckpointItem[];
  readonly undoTotal: number;
  readonly undoOffset: number;
}

async function makePluginHarness(
  worktrees: ReturnType<typeof createWorktreeStore>,
  dataDir: string,
) {
  const listeners = new Map<string, ((payload: unknown) => void | Promise<void>)[]>();
  const states: StateView[] = [];
  const ctx: Record<string, unknown> = {
    'worktrees:store': worktrees,
    fs: () => controlledFs,
  };
  ctx['on'] = (event: string, handler: (payload: unknown) => void | Promise<void>) => {
    const next = [...(listeners.get(event) ?? []), handler];
    listeners.set(event, next);
    return () =>
      listeners.set(
        event,
        next.filter((item) => item !== handler),
      );
  };
  ctx['emit'] = (event: string, payload: Record<string, unknown>) => {
    if (event === WORKTREES_STATE_EVENT) {
      states.push(payload['state'] as StateView);
    }
    for (const handler of [...(listeners.get(event) ?? [])]) {
      void handler(payload);
    }
  };
  ctx['effect'] = (run: () => void) => {
    run();
  };
  const resources = {
    dataDir,
    exec: controlledExec,
    file: {
      open: (path: string) =>
        Promise.resolve({
          write: (text: string) => {
            writeFileSync(path, text);
            return Promise.resolve();
          },
          dispose: () => undefined,
        }),
    },
  };
  await applyWorktreesPlugin(ctx, resources);
  return {
    lastState: () => {
      const state = states.at(-1);
      if (state === undefined) {
        throw new Error('插件没发出状态事件');
      }
      return state;
    },
    command: async (payload: Record<string, unknown>) => {
      for (const handler of [...(listeners.get(WORKTREES_COMMAND_EVENT) ?? [])]) {
        await handler(payload);
      }
    },
  };
}

describe('撤回中心分页', () => {
  it('250 条记录时状态带总数 250，第二页取到最早的 50 条', async () => {
    const worktrees = makeStore();
    for (let index = 0; index < 250; index += 1) {
      worktrees.insertUndo(undoEntry(index));
    }
    const harness = await makePluginHarness(worktrees, makeDataDir());

    await harness.command({ op: 'state' });
    const firstPage = harness.lastState();
    expect(firstPage.undoTotal).toBe(250);
    expect(firstPage.undoOffset).toBe(0);
    expect(firstPage.undoHistory).toHaveLength(UNDO_PAGE_SIZE);
    // 第一页是最新的 200 条，最早的那 50 条不在里面，只能靠分页取。
    expect(firstPage.undoHistory[0]?.id).toBe('u-249');
    expect(firstPage.undoHistory.map((item) => item.id)).not.toContain('u-000');
    expect(firstPage.undoHistory.map((item) => item.id)).not.toContain('u-049');

    await harness.command({ op: 'undoHistoryPage', offset: UNDO_PAGE_SIZE });
    const secondPage = harness.lastState();
    expect(secondPage.op).toBe('undoHistoryPage');
    expect(secondPage.errors).toEqual([]);
    expect(secondPage.undoTotal).toBe(250);
    expect(secondPage.undoOffset).toBe(200);
    expect(secondPage.undoHistory.map((item) => item.id)).toEqual(
      Array.from({ length: 50 }, (_, index) => `u-${String(49 - index).padStart(3, '0')}`),
    );
  });

  it('混插恢复点时总数只算写入，按已显示条数翻页不再取回已显示的那条', async () => {
    const worktrees = makeStore();
    // c2,w2,c1,w1：旧做法把 4 条都算进总数，offset=2 又只取回已显示的 w1，提示永远不消。
    worktrees.insertUndo(undoEntry(1, 1));
    worktrees.insertUndo(checkpointEntry(1, 2));
    worktrees.insertUndo(undoEntry(2, 3));
    worktrees.insertUndo(checkpointEntry(2, 4));

    const harness = await makePluginHarness(worktrees, makeDataDir());
    await harness.command({ op: 'state' });
    const first = harness.lastState();
    expect(first.undoTotal).toBe(2);
    expect(first.undoHistory.map((item) => item.id)).toEqual(['u-002', 'u-001']);
    // 恢复点照旧单列，回到恢复点那条路不受影响。
    expect(first.checkpoints?.map((item) => item.id)).toEqual(['c-002', 'c-001']);

    await harness.command({ op: 'undoHistoryPage', offset: first.undoHistory.length });
    const older = harness.lastState();
    expect(older.errors).toEqual([]);
    expect(older.undoOffset).toBe(2);
    expect(older.undoHistory).toEqual([]);
    // 界面把这一页接在已显示的后面，空页不添新的；「还有 N 条」算 undoTotal - 已显示条数，必须归零。
    const shown = [...first.undoHistory, ...older.undoHistory];
    expect(new Set(shown.map((item) => item.id)).size).toBe(2);
    expect(older.undoTotal - shown.length).toBe(0);
  });

  it('恢复点不计入分页偏移：按已显示条数翻到底能取齐所有更早的写入', async () => {
    const worktrees = makeStore();
    const writeCount = UNDO_PAGE_SIZE + 50;
    for (let index = 0; index < writeCount; index += 1) {
      worktrees.insertUndo(undoEntry(index, 1000 + index * 2));
      worktrees.insertUndo(checkpointEntry(index, 1000 + index * 2 + 1));
    }
    expect(worktrees.countUndo()).toBe(writeCount * 2);
    expect(worktrees.countUndo(undefined, { excludeRelativePath: CHECKPOINT_RECORD_MARKER })).toBe(
      writeCount,
    );
    const expectedNewest = ['u-249', 'u-248', 'u-247'];
    expect(
      worktrees
        .listUndo(undefined, { limit: 3, excludeRelativePath: CHECKPOINT_RECORD_MARKER })
        .map((entry) => entry.id),
    ).toEqual(expectedNewest);
    expect(
      worktrees
        .listUndo('wt-1', { limit: 3, excludeRelativePath: CHECKPOINT_RECORD_MARKER })
        .map((entry) => entry.id),
    ).toEqual(expectedNewest);

    const harness = await makePluginHarness(worktrees, makeDataDir());
    await harness.command({ op: 'state' });
    const first = harness.lastState();
    expect(first.undoTotal).toBe(writeCount);
    expect(first.undoHistory).toHaveLength(UNDO_PAGE_SIZE);
    expect(first.undoHistory[0]?.id).toBe('u-249');

    await harness.command({ op: 'undoHistoryPage', offset: first.undoHistory.length });
    const second = harness.lastState();
    expect(second.errors).toEqual([]);
    expect(second.undoOffset).toBe(UNDO_PAGE_SIZE);
    expect(second.undoTotal).toBe(writeCount);
    const olderIds = second.undoHistory.map((item) => item.id);
    expect(olderIds).toEqual(
      Array.from({ length: 50 }, (_, index) => `u-${String(49 - index).padStart(3, '0')}`),
    );
    const shown = [...first.undoHistory, ...second.undoHistory];
    expect(new Set(shown.map((item) => item.id)).size).toBe(writeCount);

    await harness.command({ op: 'undoHistoryPage', offset: shown.length });
    const last = harness.lastState();
    expect(last.undoHistory).toEqual([]);
    expect(last.undoTotal - shown.length).toBe(0);
  });

  it('store 自己按页读也读得到最早那 50 条，总数按副本分得开', () => {
    const worktrees = makeStore();
    for (let index = 0; index < 250; index += 1) {
      worktrees.insertUndo(undoEntry(index));
    }

    expect(worktrees.countUndo()).toBe(250);
    expect(worktrees.countUndo('wt-1')).toBe(250);
    expect(worktrees.countUndo('wt-none')).toBe(0);
    expect(worktrees.listUndo(undefined, { limit: 200, offset: 0 })).toHaveLength(200);
    expect(
      worktrees.listUndo(undefined, { limit: 200, offset: 200 }).map((entry) => entry.id),
    ).toEqual(Array.from({ length: 50 }, (_, index) => `u-${String(49 - index).padStart(3, '0')}`));
    expect(worktrees.listUndo(undefined)).toHaveLength(250);
  });
});
