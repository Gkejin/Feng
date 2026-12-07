import { describe, expect, it } from 'vitest';
import { MEMORY_STORE_SERVICE } from '../../packages/store/src/index';

const { default: applyMemoryPlugin } = await import('../../plugins/memory/server/index.mjs');

interface Compose {
  firstMessage(input: Record<string, unknown>): string | null;
}

// 故意把小组便签放在共用便签前面，验证首条里共用必须先出现。
const blocks = [
  {
    id: 'g1-note',
    scope: 'group',
    groupId: 'g1',
    memberId: '',
    label: '小组口径',
    content: 'g1 专属便签',
    version: 1,
  },
  {
    id: 'shared-note',
    scope: 'group',
    groupId: '',
    memberId: '',
    label: '共用口径',
    content: '各小组共用便签',
    version: 1,
  },
];

async function makeCompose(): Promise<Compose> {
  const provided = new Map<string, unknown>();
  const memory = {
    list: () => blocks,
    write: () => {
      throw new Error('这个用例不写便签');
    },
  };
  await applyMemoryPlugin(
    {
      [MEMORY_STORE_SERVICE]: memory,
      'settings:service': {
        all: () => ({
          values: {
            'memory.loadRules': false,
            'memory.shareAcrossGroups': false,
          },
        }),
      },
      on: () => () => undefined,
      effect: (register: () => () => void) => {
        register();
        return () => undefined;
      },
      emit: () => undefined,
    },
    {
      provide: (name: string, value: unknown) => {
        provided.set(name, value);
        return { dispose: () => undefined };
      },
    },
  );
  return provided.get('compose') as Compose;
}

function occurrences(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

describe('记忆首条带上各小组共用便签', () => {
  it('g1 新对话带上共用便签并排在小组便签前', async () => {
    const text = (await makeCompose()).firstMessage({
      groupId: 'g1',
      memberId: 'feng',
      taskText: '做这件活',
    });
    expect(text).not.toBeNull();
    expect(text).toContain('各小组共用便签');
    expect(text).toContain('g1 专属便签');
    expect(text!.indexOf('各小组共用便签')).toBeLessThan(text!.indexOf('g1 专属便签'));
  });

  it('g2 新对话只带共用便签，不带 g1 专属便签', async () => {
    const text = (await makeCompose()).firstMessage({
      groupId: 'g2',
      memberId: 'feng',
      taskText: '做这件活',
    });
    expect(text).toContain('各小组共用便签');
    expect(text).not.toContain('g1 专属便签');
  });

  it('小组编号为空时共用便签只出现一次', async () => {
    const text = (await makeCompose()).firstMessage({
      groupId: '',
      memberId: 'feng',
      taskText: '做这件活',
    });
    expect(text).toContain('各小组共用便签');
    expect(occurrences(text!, '各小组共用便签')).toBe(1);
    expect(text).not.toContain('g1 专属便签');
  });
});
