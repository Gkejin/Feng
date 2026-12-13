import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MEMORY_STATE_EVENT, parseMemoryStateEvent } from '../../packages/contracts/src/index';
import { createMemoryStore, MEMORY_STORE_SERVICE, openStore } from '../../packages/store/src/index';
import { findSecrets, redact } from '../../packages/redact/index.mjs';

const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));
const { default: applyMemoryPlugin } = await import('../../plugins/memory/server/index.mjs');

type State = Record<string, unknown>;

function makeStore() {
  const dir = mkdtempSync(join(tmpdir(), 'memory-delete-unit-'));
  const store = openStore(join(dir, 'memory.db'), migrationsDir);
  const memory = createMemoryStore(store, { redact, findSecrets });
  return { store, memory };
}

async function harness(memory: ReturnType<typeof makeStore>['memory']) {
  const states: State[] = [];
  let listener: ((payload: Record<string, unknown>) => void) | undefined;
  await applyMemoryPlugin({
    [MEMORY_STORE_SERVICE]: memory,
    'settings:service': { all: () => ({ values: {} }) },
    on: (_type: string, handler: (payload: Record<string, unknown>) => void) => {
      listener = handler;
      return () => undefined;
    },
    effect: (register: () => () => void) => register(),
    emit: (_type: string, payload: { state: State }) => states.push(payload.state),
  });
  async function command(payload: Record<string, unknown>): Promise<State> {
    const op = payload['op'];
    listener!(payload);
    await expect.poll(() => states.at(-1)?.['op']).toBe(op);
    return states.at(-1)!;
  }
  return { states, command };
}

function blockIds(state: State): string[] {
  const blocks = state['blocks'] as { id: string }[];
  return blocks.map((block) => block.id);
}

function newNote(memory: ReturnType<typeof makeStore>['memory']) {
  return memory.write({
    scope: 'group',
    groupId: 'g-1',
    memberId: '',
    label: '待删便签',
    content: '要找回的正文',
    expectedVersion: 0,
    actor: '甲',
  });
}

describe('便签软删与撤回', () => {
  it('删后列表、get、read 和 compose 都不带它，撤回中心的记忆段多一条 deleted 记录', async () => {
    const { memory } = makeStore();
    const written = newNote(memory);
    expect(written.ok).toBe(true);
    const id = written.block!.id;
    const { command } = await harness(memory);

    const removed = await command({
      op: 'deleteNote',
      blockId: id,
      expectedVersion: written.block!.version,
      actor: '乙',
    });
    expect(removed['code']).toBeUndefined();
    expect(memory.get(id)).toBeNull();
    expect(memory.read('group', 'g-1', '', '待删便签')).toBeNull();
    expect(memory.list().map((block) => block.id)).not.toContain(id);
    expect(memory.listDeleted().map((block) => block.id)).toEqual([id]);

    const listed = await command({ op: 'list' });
    expect(blockIds(listed)).not.toContain(id);
    const composed = await command({ op: 'compose', groupId: 'g-1', taskText: '做任务' });
    expect(blockIds(composed)).not.toContain(id);
    expect(String(composed['composition'])).not.toContain('要找回的正文');

    const history = await command({ op: 'undoHistory' });
    const item = (history['undoHistory'] as { blockId: string; deleted?: boolean }[]).find(
      (entry) => entry.blockId === id,
    );
    expect(item).toMatchObject({ blockId: id, deleted: true, beforeText: '要找回的正文' });
    const parsed = parseMemoryStateEvent({
      type: MEMORY_STATE_EVENT,
      pluginId: 'memory',
      state: history,
    });
    expect(parsed!.state.undoHistory).toContainEqual(item);
  });

  it('撤销删除整条找回：正文、范围、标签照原样，版本接着往上加', async () => {
    const { memory } = makeStore();
    const written = newNote(memory);
    const id = written.block!.id;
    const { command } = await harness(memory);
    const removed = await command({
      op: 'deleteNote',
      blockId: id,
      expectedVersion: written.block!.version,
      actor: '乙',
    });
    const deletedVersion = (removed['block'] as { version: number }).version;
    expect(deletedVersion).toBe(written.block!.version + 1);

    const undone = await command({
      op: 'undo',
      blockId: id,
      expectedVersion: deletedVersion,
      actor: '丙',
    });
    expect(undone['code']).toBeUndefined();
    const restored = undone['block'] as {
      id: string;
      content: string;
      scope: string;
      groupId: string;
      memberId: string;
      label: string;
      version: number;
    };
    expect(restored).toMatchObject({
      id,
      content: '要找回的正文',
      scope: 'group',
      groupId: 'g-1',
      memberId: '',
      label: '待删便签',
      version: deletedVersion + 1,
    });
    expect(memory.get(id)).toMatchObject({ content: '要找回的正文', label: '待删便签' });
    expect(memory.listDeleted()).toEqual([]);
    expect(memory.changes(id).at(-1)).toMatchObject({
      beforeText: '',
      afterText: '要找回的正文',
    });
    const history = await command({ op: 'undoHistory' });
    const item = (history['undoHistory'] as { blockId: string; deleted?: boolean }[]).find(
      (entry) => entry.blockId === id,
    );
    expect(item!.deleted).toBeUndefined();
  });

  it('删除带的版本号对不上报冲突，便签还在', async () => {
    const { memory } = makeStore();
    const written = newNote(memory);
    const id = written.block!.id;
    const { command } = await harness(memory);
    const state = await command({
      op: 'deleteNote',
      blockId: id,
      expectedVersion: written.block!.version + 1,
    });
    expect(state).toMatchObject({ op: 'deleteNote', code: 'memory-version-conflict' });
    expect((state['current'] as { content: string }).content).toBe('要找回的正文');
    expect(memory.get(id)?.content).toBe('要找回的正文');
    expect(memory.listDeleted()).toEqual([]);
  });

  it('删除没带版本号或编号找不到时回人话', async () => {
    const { memory } = makeStore();
    const { command } = await harness(memory);
    const noVersion = await command({ op: 'deleteNote', blockId: 'mb-1' });
    expect(noVersion).toMatchObject({ code: 'memory-version-required' });
    const missing = await command({ op: 'deleteNote', blockId: 'mb-不存在', expectedVersion: 0 });
    expect(missing).toMatchObject({
      code: 'memory-block-missing',
      error: '找不到这条便签，可能已经删了',
    });
    expect(memory.list()).toEqual([]);
  });

  it('store 层删除留一条删除前原文，已删块不再占日常读取的位置', () => {
    const { memory } = makeStore();
    const written = newNote(memory);
    const id = written.block!.id;
    const removed = memory.remove(id, '乙', written.block!.version);
    expect(removed.ok).toBe(true);
    const change = memory.changes(id).at(-1)!;
    expect(change).toMatchObject({ beforeText: '要找回的正文', afterText: '' });
    expect(memory.list()).toEqual([]);
    expect(memory.get(id)).toBeNull();
    expect(memory.read('group', 'g-1', '', '待删便签')).toBeNull();
    expect(memory.listDeleted().map((block) => block.id)).toEqual([id]);
    expect(memory.remove(id, '乙', written.block!.version + 1).code).toBe('memory-block-missing');
  });
});
