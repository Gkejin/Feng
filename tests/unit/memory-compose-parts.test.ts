import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { readRulesTextDetailed } from '../../apps/base/src/memory-rules';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities';
import {
  MEMORY_RULES_READER_SERVICE,
  MEMORY_STATE_EVENT,
  parseMemoryStateEvent,
  type MemoryStateEvent,
} from '../../packages/contracts/src/memory';
import { MEMORY_STORE_SERVICE } from '../../packages/store/src/index';

const { default: applyMemoryPlugin } = await import('../../plugins/memory/server/index.mjs');

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface HarnessOptions {
  readonly files?: Readonly<Record<string, string>>;
  readonly loadRules?: boolean;
  /** 规则路径，相对临时根目录；默认是根目录下的一份文件。 */
  readonly rulesPath?: string;
  /** 不传就用基座现在挂给插件的带原因读法。 */
  readonly reader?: (path: string) => unknown;
  readonly blocks?: readonly Record<string, unknown>[];
}

interface Harness {
  readonly root: string;
  readonly rulesPath: string;
  compose(input?: Record<string, unknown>): Promise<MemoryStateEvent['state']>;
}

async function harness(options: HarnessOptions = {}): Promise<Harness> {
  const root = mkdtempSync(join(tmpdir(), 'memory-compose-parts-'));
  dirs.push(root);
  for (const [name, content] of Object.entries(options.files ?? {})) {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content, 'utf8');
  }
  const configured = options.rulesPath ?? '规则.md';
  const rulesPath = isAbsolute(configured) ? configured : join(root, configured);
  const values: Record<string, unknown> = {
    'memory.rulesPath': rulesPath,
    'memory.loadRules': options.loadRules === true,
    'memory.shareAcrossGroups': false,
  };
  const states: MemoryStateEvent['state'][] = [];
  let listener: ((payload: Record<string, unknown>) => void) | undefined;
  await applyMemoryPlugin(
    {
      [MEMORY_RULES_READER_SERVICE]:
        options.reader ?? ((path: string) => readRulesTextDetailed(path)),
      [MEMORY_STORE_SERVICE]: {
        list: () => options.blocks ?? [],
        changes: () => [],
        write: () => ({ ok: true }),
      },
      fs: createPluginCapabilities('memory', {
        pluginDir: fileURLToPath(new URL('../../plugins/memory/', import.meta.url)),
        dataDir: root,
      }).fs,
      'settings:service': { all: () => ({ values }) },
      on: (_type: string, handler: (payload: Record<string, unknown>) => void) => {
        listener = handler;
        return () => undefined;
      },
      effect: (register: () => () => void) => register(),
      emit: (_type: string, payload: Record<string, unknown>) =>
        states.push(payload['state'] as MemoryStateEvent['state']),
    },
    {
      provide(name: string, value: unknown) {
        if (name === 'compose') {
          expect(typeof (value as { firstMessage?: unknown }).firstMessage).toBe('function');
        }
        return { dispose: () => undefined };
      },
    },
  );
  return {
    root,
    rulesPath,
    async compose(input = {}) {
      const requestId = `unit-${states.length + 1}`;
      listener!({
        op: 'compose',
        requestId,
        groupId: 'g1',
        memberId: 'm1',
        taskText: '开始干活',
        ...input,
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

const note = (
  id: string,
  label: string,
  content: string,
  scope: 'group' | 'member',
  groupId: string,
  memberId: string,
) => ({
  id,
  scope,
  groupId,
  memberId,
  label,
  content,
  version: 1,
  limitBytes: 4096,
  limitLines: 200,
  updatedAt: 1,
});

describe('compose 回包给出拆好的清单', () => {
  it('开关开、记忆文件夹里有通用记忆：报出实际读到的文件和行数', async () => {
    const core = join('记忆', '通用记忆.md');
    const h = await harness({
      loadRules: true,
      rulesPath: '.',
      files: { [core]: '第一条规则\n第二条规则\n', '通用记忆.md': '老位置的规则\n' },
    });
    const state = await h.compose();
    expect(state.op).toBe('compose');
    expect(state.composeParts).toMatchObject({
      rules: { loaded: true, path: join(h.root, core), lines: 2, problem: '' },
      groupNotes: [],
      memberNotes: [],
    });
    expect(state.composeParts!.rules.path.endsWith('通用记忆.md')).toBe(true);
    expect(state.composition).toContain('第一条规则');
    expect(state.carried).toBe(true);
  });

  it('开关关着：清单说没开，首条不带规则', async () => {
    const core = join('记忆', '通用记忆.md');
    const h = await harness({
      loadRules: false,
      rulesPath: '.',
      files: { [core]: '这条不该带上\n' },
    });
    const state = await h.compose();
    expect(state.composeParts!.rules).toEqual({
      loaded: false,
      path: '',
      lines: 0,
      problem: '',
    });
    expect(state.composition).not.toContain('这条不该带上');
  });

  it('读法带原因但读不到：清单留着原因，首条里也写明', async () => {
    const reason = '读不到规则文件：系统找不到指定的路径';
    const h = await harness({
      loadRules: true,
      reader: () => ({ text: '', problem: reason }),
    });
    const state = await h.compose();
    expect(state.composeParts!.rules.problem).toBe(reason);
    expect(state.composition).toContain('规则没读到：' + reason);
    expect(state.carried).toBe(true);
  });

  it('小组便签和成员便签各一条：编号和名字照实列出', async () => {
    const h = await harness({
      blocks: [
        note('g-note', '小组口径', '群便签正文', 'group', 'g1', ''),
        note('m-note', '成员偏好', '成员便签正文', 'member', 'g1', 'm1'),
      ],
    });
    const state = await h.compose();
    expect(state.composeParts!.groupNotes).toEqual([{ id: 'g-note', label: '小组口径' }]);
    expect(state.composeParts!.memberNotes).toEqual([{ id: 'm-note', label: '成员偏好' }]);
    expect(state.composition).toContain('群便签正文');
    expect(state.composition).toContain('成员便签正文');
  });

  it('契约解析留住清单和 carried，形状不对只丢这两项', async () => {
    const h = await harness({ loadRules: true, files: { '规则.md': '契约用的规则\n' } });
    const state = await h.compose();
    const parsed = parseMemoryStateEvent({
      type: MEMORY_STATE_EVENT,
      pluginId: 'memory',
      state,
    });
    expect(parsed).not.toBeNull();
    expect(parsed!.state.composeParts).toEqual(state.composeParts);
    expect(parsed!.state.carried).toBe(state.carried);

    const broken = parseMemoryStateEvent({
      type: MEMORY_STATE_EVENT,
      pluginId: 'memory',
      state: {
        ...state,
        composeParts: { rules: '不是对象' },
        carried: '不是布尔',
      },
    });
    expect(broken).not.toBeNull();
    expect(broken!.state.composeParts).toBeUndefined();
    expect(broken!.state.carried).toBeUndefined();
    expect(broken!.state.blocks).toEqual(state.blocks);
  });
});
