import { describe, expect, it, vi } from 'vitest';

interface HandoffResult {
  requestId: string;
  op: string;
  taskId: string;
  ok: boolean;
  canceled?: true;
  error?: string;
  reason?: string;
  folder?: string;
  copied?: string[];
  missing?: string[];
}

interface StatePayload {
  type: string;
  pluginId: string;
  state: { handoff: HandoffResult | null };
}

type Handler = (payload: unknown) => void;

const serverUrl = new URL('../../plugins/task-board/server/index.mjs', import.meta.url).href;
const { default: apply } = (await import(serverUrl)) as {
  default: (ctx: unknown, resources: unknown) => unknown;
};

const TASK = {
  id: 'task-7',
  title: '修好登录页',
  status: 'accepted',
  goal: '登录按钮和输入框对齐',
  steps: ['量间距', '改样式'],
  writeScope: ['apps/ui/src/login.css'],
  verify: '截图里按钮和输入框左边对齐',
  lastMemberId: 'feng',
  lastSessionId: 'session-7',
  claim: null,
  order: 1,
  createdAt: 1,
  workspace: { path: 'D:/w' },
  submission: {
    summary: '改了左边距',
    changedFiles: ['apps/ui/src/login.css'],
  },
  review: { note: '对齐了' },
};

interface Harness {
  handler: Handler;
  states: StatePayload[];
  askHost: ReturnType<typeof vi.fn>;
  search: ReturnType<typeof vi.fn>;
}

/** 用假 ctx / resources 起插件：askHost 代办、知识服务、设置和任务存档都是替身。 */
function setup(): Harness {
  const states: StatePayload[] = [];
  let handler: Handler = () => undefined;
  const search = vi.fn().mockResolvedValue({ passages: [] });
  const ctx = {
    on(event: string, listener: Handler) {
      if (event === 'task-board/command') handler = listener;
      return () => undefined;
    },
    emit(event: string, payload: Record<string, unknown>) {
      if (event === 'task-board/state') states.push(payload as unknown as StatePayload);
    },
    effect(fn: () => (() => void) | void) {
      fn();
    },
    fs: vi.fn(),
    'settings:service': {
      all: () => ({ values: { 'knowledge.directory': 'D:/知识' } }),
    },
    'knowledge:service': { search },
    'task-center:store': {
      load: () => ({ meta: null, tasks: [TASK], skipped: [] }),
      recentEvents: () => [],
      save: () => undefined,
    },
  };
  const askHost = vi.fn().mockResolvedValue({});
  apply(ctx, { askHost });
  return { handler, states, askHost, search };
}

/** 命令是异步的，等带对应 requestId 的状态事件再断言。 */
async function send(h: Harness, payload: Record<string, unknown>): Promise<HandoffResult> {
  const requestId = String(payload['requestId']);
  h.handler(payload);
  for (let i = 0; i < 50; i += 1) {
    const handoff = h.states.at(-1)?.state?.handoff;
    if (handoff?.requestId === requestId) return handoff;
    await new Promise((done) => setTimeout(done, 0));
  }
  throw new Error('没收到回执：' + requestId);
}

describe('任务资料包后端：导出与交付文件', () => {
  it('exportHandoff：选文件夹 → 组内容 → 写盘，结果按 requestId 随 task-board/state 回界面', async () => {
    const h = setup();
    h.askHost
      .mockResolvedValueOnce({ folder: 'D:/交接', token: 'tok-1' })
      .mockResolvedValueOnce({ run: { bars: [{ title: '读文件', body: 'login.css' }], steps: [] } })
      .mockResolvedValueOnce({
        folder: 'D:/交接/交接-task-7',
        copied: ['apps/ui/src/login.css'],
        missing: [],
      });

    const result = await send(h, { op: 'exportHandoff', requestId: 'r1', taskId: 'task-7' });

    expect(result).toMatchObject({
      requestId: 'r1',
      op: 'exportHandoff',
      taskId: 'task-7',
      ok: true,
      folder: 'D:/交接/交接-task-7',
      copied: ['apps/ui/src/login.css'],
      missing: [],
    });
    expect(h.states.at(-1)?.type).toBe('task-board/state');
    const calls = h.askHost.mock.calls;
    expect(calls[0]?.[0]).toBe('taskHandoffFolder');
    expect(calls[1]?.[0]).toBe('taskHandoffSession');
    expect(calls[1]?.[1]).toEqual({ taskId: 'task-7' });
    expect(calls[2]?.[0]).toBe('taskHandoffWrite');
    const writeArgs = calls[2]?.[1] as unknown as {
      token: string;
      documents: Record<string, string>;
      files: { taskId: string; relative: string }[];
    };
    expect(writeArgs.token).toBe('tok-1');
    expect(Object.keys(writeArgs.documents)).toEqual([
      '任务卡.md',
      '会话.md',
      '交付清单.md',
      '相关记忆.md',
    ]);
    expect(writeArgs.documents['任务卡.md']).toContain('# 修好登录页');
    expect(writeArgs.documents['会话.md']).toContain('# 会话：修好登录页');
    expect(writeArgs.files).toEqual([{ taskId: 'task-7', relative: 'apps/ui/src/login.css' }]);
    expect(h.search).toHaveBeenCalledWith('D:/知识', expect.stringContaining('修好登录页'), 5);
  });

  it('用户在选文件夹时取消：回 ok:false + canceled:true，不当错误', async () => {
    const h = setup();
    h.askHost.mockResolvedValueOnce({ canceled: true });

    const result = await send(h, { op: 'exportHandoff', requestId: 'r2', taskId: 'task-7' });

    expect(result).toEqual({
      requestId: 'r2',
      op: 'exportHandoff',
      taskId: 'task-7',
      ok: false,
      canceled: true,
    });
    expect(result.error).toBeUndefined();
    expect(h.askHost).toHaveBeenCalledTimes(1);
  });

  it('选文件夹真失败按报错回，不带 canceled', async () => {
    const h = setup();
    h.askHost.mockRejectedValueOnce(new Error('对话框打不开'));

    const result = await send(h, { op: 'exportHandoff', requestId: 'r3', taskId: 'task-7' });

    expect(result.ok).toBe(false);
    expect(result.error).toContain('对话框打不开');
    expect(result.canceled).toBeUndefined();
    expect(h.askHost).toHaveBeenCalledTimes(1);
  });

  it('找不到任务就不往下写盘', async () => {
    const h = setup();
    h.askHost.mockResolvedValueOnce({ folder: 'D:/交接', token: 'tok-1' });

    const result = await send(h, { op: 'exportHandoff', requestId: 'r4', taskId: 'nope' });

    expect(result.ok).toBe(false);
    expect(result.error).toContain('找不到任务 nope');
    expect(h.askHost).toHaveBeenCalledTimes(1);
  });

  it('知识服务问话出错写成原因塞进相关记忆，不拦着导出', async () => {
    const h = setup();
    h.search.mockRejectedValueOnce(new Error('知识库索引坏了'));
    h.askHost
      .mockResolvedValueOnce({ folder: 'D:/交接', token: 'tok-1' })
      .mockResolvedValueOnce({ run: null })
      .mockResolvedValueOnce({ folder: 'D:/交接', copied: [], missing: [] });

    const result = await send(h, { op: 'exportHandoff', requestId: 'r5', taskId: 'task-7' });

    expect(result.ok).toBe(true);
    const writeCall = h.askHost.mock.calls.find((call) => call[0] === 'taskHandoffWrite');
    const writeArgs = writeCall?.[1] as unknown as { documents: Record<string, string> };
    expect(writeArgs.documents['相关记忆.md']).toContain('知识库索引坏了');
  });

  it('deliveryFile：打开/定位/复制路径交外壳办，成功结果按 requestId 回界面', async () => {
    const h = setup();
    h.askHost.mockResolvedValueOnce({ ok: true });

    const result = await send(h, {
      op: 'deliveryFile',
      requestId: 'r6',
      taskId: 'task-7',
      relative: 'apps/ui/src/login.css',
      action: 'reveal',
    });

    expect(result).toEqual({
      requestId: 'r6',
      op: 'deliveryFile',
      taskId: 'task-7',
      ok: true,
    });
    expect(h.askHost).toHaveBeenCalledWith('taskDeliveryFile', {
      taskId: 'task-7',
      relative: 'apps/ui/src/login.css',
      action: 'reveal',
    });
    expect(h.states.at(-1)?.type).toBe('task-board/state');
  });

  it('deliveryFile：外壳回办不到就带原因，外壳抛错也按失败回执', async () => {
    const h = setup();
    h.askHost.mockResolvedValueOnce({ ok: false, reason: '文件不在了' });

    const failed = await send(h, {
      op: 'deliveryFile',
      requestId: 'r7',
      taskId: 'task-7',
      relative: 'gone.txt',
      action: 'open',
    });
    expect(failed).toMatchObject({ requestId: 'r7', ok: false, reason: '文件不在了' });

    h.askHost.mockRejectedValueOnce(new Error('没接上外壳'));
    const thrown = await send(h, {
      op: 'deliveryFile',
      requestId: 'r8',
      taskId: 'task-7',
      relative: 'a.txt',
      action: 'copyPath',
    });
    expect(thrown).toMatchObject({ requestId: 'r8', ok: false });
    expect(thrown.reason).toContain('没接上外壳');
  });
});
