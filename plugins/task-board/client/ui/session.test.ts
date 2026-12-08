import { afterEach, describe, expect, it, vi } from 'vitest';
import { pluginEventOwner } from '@feng/contracts';
import type * as ContractsModule from '@feng/contracts';
import type { Dict, PluginHost } from '@host';

vi.mock('@feng/contracts', async (importOriginal) => {
  const actual = await importOriginal<typeof ContractsModule>();
  return { ...actual, pluginEventOwner: vi.fn(actual.pluginEventOwner) };
});
import { parseTaskBoardState, startTaskBoard, type TaskBoardData } from './session';

describe('工作统计', () => {
  it('统计取状态里和 center 平级的 reports；三份全文不再从状态里读', () => {
    const row = {
      name: '风',
      tasks: 3,
      accepted: 2,
      duration: '1 小时',
      tokenReported: true,
      input: 12_000,
      costReported: false,
      cost: 0,
      currency: '',
    };
    const state = parseTaskBoardState({
      center: { tasks: [] },
      reports: { stats: { byMember: [row], byType: [] }, handoff: '# 不再读' },
    });
    expect(state.center.reports).toEqual({ stats: { byMember: [row], byType: [] } });
  });

  it('没有 reports 时统计为空', () => {
    expect(parseTaskBoardState({ center: {} }).center.reports).toEqual({
      stats: { byMember: [], byType: [] },
    });
  });
});

describe('任务中心状态事件来源', () => {
  it('本次交付解析产物、绝对位置和差异，旧状态没有这些字段也能读', () => {
    const state = parseTaskBoardState({
      center: {
        tasks: [
          {
            id: 't1',
            workspace: { path: 'D:/副本/t1' },
            submission: {
              summary: '改好了',
              changedFiles: ['src/a.ts', 'docs/交付.md'],
              artifacts: [
                {
                  path: 'docs/交付.md',
                  absolutePath: 'D:/副本/t1/docs/交付.md',
                  type: '文档',
                  description: '程序从工作目录收集的新文档',
                },
              ],
              diffs: { 'src/a.ts': '@@ -1 +1 @@\n-a\n+b' },
            },
          },
          { id: 'old', submission: { changedFiles: ['a.ts'] } },
        ],
      },
    });
    expect(state.center.tasks[0]).toMatchObject({
      workspacePath: 'D:/副本/t1',
      artifacts: [{ path: 'docs/交付.md', absolutePath: 'D:/副本/t1/docs/交付.md' }],
      diffs: { 'src/a.ts': '@@ -1 +1 @@\n-a\n+b' },
    });
    expect(state.center.tasks[1]).toMatchObject({ artifacts: [], diffs: {} });
  });

  it('交回里带提交号和分支时一起解析出来', () => {
    const state = parseTaskBoardState({
      center: {
        tasks: [
          {
            id: 't1',
            submission: {
              summary: '改好了',
              commit: '8ad959b',
              branch: 'feat/task-board-commit',
              changedFiles: ['plugins/task-board/client/ui/session.ts'],
            },
          },
        ],
      },
    });
    expect(state.center.tasks[0]).toMatchObject({
      submissionCommit: '8ad959b',
      submissionBranch: 'feat/task-board-commit',
    });
  });

  it('交回里没有提交号和分支时读成空串', () => {
    const state = parseTaskBoardState({
      center: { tasks: [{ id: 'old', submission: { summary: '改好了' } }] },
    });
    expect(state.center.tasks[0]).toMatchObject({
      submissionCommit: '',
      submissionBranch: '',
    });
  });

  it('任务停住时读出 held，老任务没这项读成 false', () => {
    const state = parseTaskBoardState({
      center: { tasks: [{ id: 't1', held: true }, { id: 'old' }] },
    });
    expect(state.center.tasks[0]?.held).toBe(true);
    expect(state.center.tasks[1]?.held).toBe(false);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('别的 pluginId 发同名 task-board/state 时 store 保持不变', () => {
    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    let receive: ((event: Dict) => void) | null = null;
    let service: { readonly store: { getState(): TaskBoardData } } | null = null;
    const host = {
      backend: { command: vi.fn().mockResolvedValue(undefined) },
      events: {
        on: (_type: string, listener: (event: Dict) => void) => {
          receive = listener;
          return () => undefined;
        },
      },
      commands: { register: vi.fn() },
      connection: { on: vi.fn() },
      services: {
        provide: (_ref: unknown, value: { readonly store: { getState(): TaskBoardData } }) => {
          service = value;
          return () => undefined;
        },
      },
    } as unknown as PluginHost;
    const stop = startTaskBoard(host);
    try {
      const listener = receive as unknown as (event: Dict) => void;
      vi.mocked(pluginEventOwner).mockClear();
      listener({
        type: 'task-board/state',
        pluginId: 'task-board',
        state: { tasks: [{ id: 'real-task' }], decisions: [], usageByGroup: [] },
      });
      const boardService = service as unknown as { store: { getState(): TaskBoardData } };
      const before = boardService.store.getState();
      expect(before.tasks.map((task) => task.id)).toEqual(['real-task']);
      expect(pluginEventOwner).toHaveBeenCalledWith('task-board/state');

      listener({
        type: 'task-board/state',
        pluginId: 'sample-panel',
        state: { tasks: [{ id: 'forged-task' }], decisions: [], usageByGroup: [] },
      });
      expect(boardService.store.getState()).toBe(before);
      expect(boardService.store.getState().tasks.map((task) => task.id)).toEqual(['real-task']);
    } finally {
      stop();
    }
  });
});
