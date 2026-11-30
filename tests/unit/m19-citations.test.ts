import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createMemoryStore, openStore } from '../../packages/store/src/index';
import { findSecrets, redact } from '../../packages/redact/index.mjs';

const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));
const { CITATION_NOTE, composeFirstMessage, createCitationService } =
  await import('../../plugins/memory/state.mjs');
const { createRunState, extractCitations, projectUpdate } =
  await import('../../plugins/render-run/state.mjs');

let clock = 1_700_010_000_000;

function makeStore() {
  const dir = mkdtempSync(join(tmpdir(), 'm19-citations-unit-'));
  // Windows 下 DatabaseSync 句柄释放是异步的，测试结束不立刻删目录，避免 EPERM。
  const store = openStore(join(dir, 'memory.db'), migrationsDir);
  const memory = createMemoryStore(store, {
    redact,
    findSecrets,
    now: () => {
      clock += 1;
      return clock;
    },
  });
  return { store, memory };
}

function writeBlock(memory: ReturnType<typeof createMemoryStore>, input = {}) {
  const result = memory.write({
    scope: 'group',
    groupId: 'g-cite',
    memberId: '',
    label: '原文',
    content: '第一行原文\n第二行原文\n第三行原文',
    expectedVersion: 0,
    actor: 'm19-unit',
    ...input,
  });
  expect(result.ok).toBe(true);
  return result.block!;
}

describe('M19 首句拼装与引用说明', () => {
  it('每个记忆块前有固定标号、块内每行不动、末尾带导出常量说明', () => {
    const groupBlocks = [
      { id: 'mb-1', content: '  首行缩进不动\n第二行\n\n末行后空格  ' },
      { id: 'mb-2', content: '另一块第一行\n另一块第二行' },
    ];
    const memberBlocks = [{ id: 'mb-3', content: '私有记忆一行' }];
    const text = composeFirstMessage({
      settings: { 'memory.loadRules': false },
      groupBlocks,
      memberBlocks,
      taskText: '回答这个问题',
    });

    for (const block of groupBlocks) {
      expect(text).toContain(`[记忆:${block.id}]`);
      expect(text).toContain(block.content);
      expect(text.indexOf(`[记忆:${block.id}]`)).toBeLessThan(text.indexOf(block.content));
    }
    expect(text).toContain('[记忆:mb-3]');
    expect(text).toContain('—— 以下是群记忆 ——');
    expect(text).toContain('—— 以下是成员私有记忆 ——');
    expect(text).toContain('—— 以下是任务正文 ——');
    expect(text.endsWith(CITATION_NOTE)).toBe(true);
    expect(CITATION_NOTE).toContain('[记忆:编号]');
  });
});

describe('M19 结果块抽取引用', () => {
  const answer = '整块看这里 [记忆:mb-1]，细节看 [记忆:mb-2#L2-3]，坏标号 [记忆:mb-x#L] 原样留着。';

  it('认出整块和带行号两个引用，坏标号不报错也不改正文', () => {
    const citations = extractCitations(answer, {
      resolve: (blockId) =>
        blockId === 'mb-1'
          ? { version: 4, content: '一', title: '原文', scope: 'group', groupId: 'g', memberId: '' }
          : { content: '二\n三' },
    });

    expect(citations).toHaveLength(2);
    expect(citations[0]).toMatchObject({
      blockId: 'mb-1',
      from: null,
      to: null,
      start: answer.indexOf('[记忆:mb-1]'),
      end: answer.indexOf('[记忆:mb-1]') + '[记忆:mb-1]'.length,
      version: 4,
      title: '原文',
      scope: 'group',
      groupId: 'g',
    });
    expect(citations[1]).toMatchObject({
      blockId: 'mb-2',
      from: 2,
      to: 3,
      start: answer.indexOf('[记忆:mb-2#L2-3]'),
      end: answer.indexOf('[记忆:mb-2#L2-3]') + '[记忆:mb-2#L2-3]'.length,
    });
    expect(citations[1]!.version).toMatch(/^[0-9a-f]{64}$/);
    expect(answer).toContain('[记忆:mb-x#L]');
    expect(citations.some((citation) => citation.blockId === 'mb-x')).toBe(false);
  });

  it('projectUpdate 产出的结果块带 citations 字段并记下当时版本', () => {
    const state = createRunState();
    const bar = projectUpdate(
      state,
      { kind: 'message', text: answer, raw: answer },
      { resolve: (blockId) => ({ version: blockId === 'mb-1' ? 7 : 8, content: '原文' }) },
    );
    expect(bar.citations).toHaveLength(2);
    expect(bar.citations.map((citation) => citation.version)).toEqual([7, 8]);
    expect(state.bars[0]).toBe(bar);
  });
});

describe('M19 引用回原文', () => {
  it('按块编号和行号取回原文、标题与所在层级', () => {
    const { memory } = makeStore();
    const block = writeBlock(memory);
    const service = createCitationService(memory);
    const opened = service.openCitation(block.id, { from: 2, to: 3, version: 1 });

    expect(opened.ok).toBe(true);
    expect(opened.text).toBe('第二行原文\n第三行原文');
    expect(opened.title).toBe('原文');
    expect(opened.scope).toBe('group');
    expect(opened.version).toBe(1);
  });

  it('块删了：回原文已不在并给最接近的现存版本，不抛错', () => {
    const { store, memory } = makeStore();
    const old = writeBlock(memory);
    // 留一块 id 更高的块在库里，避免删掉旧块后编号被回收、新旧块同 id。
    writeBlock(memory, { label: '留着', content: '不动的块' });
    store.db.prepare('DELETE FROM memory_blocks WHERE id = ?').run(old.id);
    const nearest = writeBlock(memory, { content: '现存版本第一行\n现存版本第二行' });
    const service = createCitationService(memory);

    expect(() =>
      service.openCitation(old.id, {
        from: 1,
        to: 2,
        label: '原文',
        scope: 'group',
        groupId: 'g-cite',
        memberId: '',
      }),
    ).not.toThrow();
    const opened = service.openCitation(old.id, {
      from: 1,
      to: 2,
      label: '原文',
      scope: 'group',
      groupId: 'g-cite',
      memberId: '',
    });
    expect(opened.ok).toBe(false);
    expect(opened.message).toBe('原文已经不在了');
    expect(opened.text).toBe('现存版本第一行\n现存版本第二行');
    expect(opened.closestBlockId).toBe(nearest.id);
  });

  it('行号超了：回原文已不在并给当前整块，不抛错', () => {
    const { memory } = makeStore();
    const block = writeBlock(memory);
    const service = createCitationService(memory);
    const opened = service.openCitation(block.id, { from: 99, to: 100, version: 1 });

    expect(opened.ok).toBe(false);
    expect(opened.message).toBe('原文已经不在了');
    expect(opened.text).toBe(block.content);
    expect(opened.closestBlockId).toBe(block.id);
  });

  it('块改过：回原文已改过并同时给当时版本与现在版本', () => {
    const { memory } = makeStore();
    const first = writeBlock(memory);
    const second = writeBlock(memory, {
      content: '改后第一行\n改后第二行\n改后第三行',
      expectedVersion: first.version,
    });
    const service = createCitationService(memory);
    const opened = service.openCitation(first.id, {
      from: 1,
      to: 2,
      version: first.version,
    });

    expect(opened.ok).toBe(false);
    expect(opened.message).toBe('原文已改过');
    expect(opened.expectedVersion).toBe(1);
    expect(opened.currentVersion).toBe(second.version);
    expect(opened.version).toBe(second.version);
    expect(opened.text).toBe('改后第一行\n改后第二行');
  });
});
