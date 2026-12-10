import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MEMORY_RULES_READER_SERVICE,
  type MemoryStateEvent,
} from '../../packages/contracts/src/memory';
import { MEMORY_STORE_SERVICE } from '../../packages/store/src/index';

const { default: applyMemoryPlugin } = await import('../../plugins/memory/server/index.mjs');

type State = NonNullable<MemoryStateEvent['state']>;
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Compose {
  firstMessage(input: Record<string, unknown>): string | null;
}

interface Harness {
  firstMessage(input: Record<string, unknown>): string | null;
  compose(option?: Record<string, unknown>): Promise<State>;
  parts(input?: Record<string, unknown>): NonNullable<State['composeParts']>;
}

const TASK = '把本周做完的列出来';

async function harness(rulesText: string): Promise<Harness> {
  const root = mkdtempSync(join(tmpdir(), 'memory-rules-sections-'));
  dirs.push(root);
  const rulesPath = join(root, '通用记忆.md');
  writeFileSync(rulesPath, rulesText, 'utf8');
  const values: Record<string, unknown> = {
    'memory.rulesPath': rulesPath,
    'memory.loadRules': true,
  };
  const states: State[] = [];
  let listener: ((payload: Record<string, unknown>) => void) | undefined;
  let service:
    | (Compose & { parts(input?: Record<string, unknown>): NonNullable<State['composeParts']> })
    | undefined;
  await applyMemoryPlugin(
    {
      [MEMORY_RULES_READER_SERVICE]: () => rulesText,
      [MEMORY_STORE_SERVICE]: { list: () => [], changes: () => [], write: () => ({ ok: true }) },
      'settings:service': { all: () => ({ values }) },
      on: (_type: string, handler: (payload: Record<string, unknown>) => void) => {
        listener = handler;
        return () => undefined;
      },
      effect: (register: () => () => void) => register(),
      emit: (_type: string, payload: Record<string, unknown>) => {
        states.push(payload['state'] as State);
      },
    },
    {
      provide(name: string, value: unknown) {
        if (name === 'compose')
          service = value as Compose & {
            parts(input?: Record<string, unknown>): NonNullable<State['composeParts']>;
          };
        return { dispose: () => undefined };
      },
    },
  );
  return {
    firstMessage: (input) => service!.firstMessage(input),
    parts: (input) => service!.parts(input),
    async compose(option = {}) {
      const requestId = 'unit-' + (states.length + 1);
      listener!({
        op: 'compose',
        requestId,
        groupId: 'g1',
        memberId: 'm1',
        taskText: TASK,
        ...option,
      });
      for (let index = 0; index < 100; index += 1) {
        const state = states.find((item) => item.requestId === requestId);
        if (state !== undefined) return state;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      throw new Error('没收到 compose 回包');
    },
  };
}

const SECTIONED = [
  '# 通用记忆',
  '',
  '## 所有会话',
  '所有会话都要守的第一条',
  '### 别当成分节的三级标题',
  '',
  '## 边界',
  '所有会话都要守的边界',
  '',
  '## 置顶',
  '主助手才看的置顶规则',
  '',
  '## 按需读取',
  '主助手才看的按需规则',
  '',
  '## 压缩说明',
  '主助手才看的压缩规则',
  '',
].join('\n');
const PLAIN = '# 通用记忆\n\n没有分节的规则照样带\n';

describe('通用记忆按会话取节', () => {
  it('派活成员会话首条只带所有会话和边界，主助手对话照旧整份', async () => {
    const h = await harness(SECTIONED);
    const member = h.firstMessage({ sessionId: 'session-1', memberId: 'm1', taskText: TASK });
    expect(member).not.toBeNull();
    expect(member).toContain('所有会话都要守的第一条');
    expect(member).toContain('### 别当成分节的三级标题');
    expect(member).toContain('所有会话都要守的边界');
    expect(member).not.toContain('## 置顶');
    expect(member).not.toContain('主助手才看的置顶规则');
    expect(member).not.toContain('## 按需读取');
    expect(member).not.toContain('## 压缩说明');
    expect(member).toContain('把本周做完的列出来');

    const main = h.firstMessage({ groupId: '', memberId: 'feng', taskText: TASK });
    expect(main).toContain('## 置顶');
    expect(main).toContain('主助手才看的置顶规则');
    expect(main).toContain('## 按需读取');
    expect(main).toContain('## 压缩说明');
  });

  it('没有「所有会话」节的通用记忆，派活首条照旧整份带', async () => {
    const h = await harness(PLAIN);
    const member = h.firstMessage({ sessionId: 'session-1', memberId: 'm1', taskText: TASK });
    expect(member).toContain('没有分节的规则照样带');
    expect(member).toContain('# 通用记忆');
    expect(h.firstMessage({ groupId: '', memberId: 'feng', taskText: TASK })).toContain(
      '没有分节的规则照样带',
    );
  });

  it('parts 按实际带的节报行数：派活报两节，主助手对话报整份', async () => {
    const h = await harness(SECTIONED);
    const parts = h.parts({ sessionId: 'session-1' });
    const mainParts = h.parts();
    expect(parts.rules.loaded).toBe(true);
    expect(parts.rules.lines).toBe(6);
    expect(mainParts.rules.lines).toBe(17);
  });
});
