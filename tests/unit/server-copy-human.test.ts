// 覆盖：画布、Chrome 扩展桥、会话清理三处服务端错误文案改为日常中文
import { describe, expect, it } from 'vitest';

const canvasUrl = new URL('../../plugins/canvas/server/index.mjs', import.meta.url).href;
const bridgeUrl = new URL('../../plugins/gemini-bridge/server/index.mjs', import.meta.url).href;
const cleanupUrl = new URL('../../plugins/session-cleanup/server/index.mjs', import.meta.url).href;

const { default: applyCanvas } = (await import(canvasUrl)) as {
  default: (ctx: unknown, resources: unknown) => () => void;
};
const { default: applyBridge } = (await import(bridgeUrl)) as {
  default: (ctx: unknown, resources: unknown) => () => void;
};
const { handleSessionCleanupCommand } = (await import(cleanupUrl)) as {
  handleSessionCleanupCommand: (
    ctx: unknown,
    resources: unknown,
    payload: Record<string, unknown>,
    deps?: { executor?: unknown },
  ) => Promise<unknown>;
};

/** 画布出错时给界面的日常中文提示。 */
const CANVAS_ERROR_TEXT =
  '没能完成画布操作，可能是文件夹位置变了或没有权限；到设置里重新选画布文件夹再试';

interface Captured {
  event: string;
  inner: Record<string, unknown>;
}

/** 收 emit 的回执：canvas / gemini 的 state 包了一层，session 是平铺。 */
function captureEmits(): { states: Captured[]; emit: (event: string, payload: unknown) => void } {
  const states: Captured[] = [];
  const emit = (event: string, payload: unknown): void => {
    if (typeof payload !== 'object' || payload === null) return;
    const record = payload as Record<string, unknown>;
    const inner =
      'state' in record && typeof record['state'] === 'object'
        ? (record['state'] as Record<string, unknown>)
        : record;
    states.push({ event, inner });
  };
  return { states, emit };
}

/** 装一个只收事件的假 ctx，返回事件监听表。 */
function makeCtx(emit: (event: string, payload: unknown) => void) {
  const listeners = new Map<string, (payload: Record<string, unknown>) => void>();
  const ctx = {
    on: (event: string, listener: (payload: Record<string, unknown>) => void): (() => void) => {
      listeners.set(event, listener);
      return () => listeners.delete(event);
    },
    emit,
    fs: (): Record<string, unknown> => ({}),
    effect: (fn: () => void): void => {
      fn();
    },
  };
  return { ctx, listeners };
}

describe('画布服务端错误文案', () => {
  it('未知 op 回日常中文，不露英文错误码', async () => {
    const { states, emit } = captureEmits();
    const { ctx, listeners } = makeCtx(emit);
    applyCanvas(ctx, { dataDir: 'C:/fake', askHost: () => Promise.resolve({}) });
    listeners.get('canvas/command')?.({ op: 'canvas.不存在', requestId: 'r1' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const state = states.at(-1)?.inner;
    expect(state?.['error']).toBe('这个操作风暂时认不出来；关掉画布再打开，或点重试');
    expect(state?.['message']).toBe('这个操作风暂时认不出来；关掉画布再打开，或点重试');
    expect(String(state?.['error'])).not.toContain('unknown-op');
  });

  it('英文异常换成日常中文提示，不回显原始异常', async () => {
    const { states, emit } = captureEmits();
    const { ctx, listeners } = makeCtx(emit);
    applyCanvas(ctx, {
      dataDir: 'C:/fake',
      askHost: () => Promise.reject(new Error('ENOENT: no such file or directory')),
    });
    listeners.get('canvas/command')?.({
      op: 'canvas.import',
      requestId: 'r2',
      name: '甲',
      canvas: {},
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const state = states.at(-1)?.inner;
    expect(state?.['ok']).toBe(false);
    expect(state?.['error']).toBe(CANVAS_ERROR_TEXT);
    expect(String(state?.['error'])).not.toContain('ENOENT');
  });

  it('外壳给的中文人话原样保留', async () => {
    const { states, emit } = captureEmits();
    const { ctx, listeners } = makeCtx(emit);
    applyCanvas(ctx, {
      dataDir: 'C:/fake',
      askHost: () => Promise.reject(new Error('用户没给权限')),
    });
    listeners.get('canvas/command')?.({
      op: 'canvas.import',
      requestId: 'r3',
      name: '甲',
      canvas: {},
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const state = states.at(-1)?.inner;
    expect(state?.['ok']).toBe(false);
    expect(state?.['error']).toBe('用户没给权限');
  });
});

describe('Chrome 扩展桥服务端错误文案', () => {
  it('不认识的命令给日常中文，不回显内部 op 字段值', () => {
    const { states, emit } = captureEmits();
    const listeners = new Map<string, (payload: Record<string, unknown>) => void>();
    const ctx = {
      on: (event: string, listener: (payload: Record<string, unknown>) => void): (() => void) => {
        listeners.set(event, listener);
        return () => listeners.delete(event);
      },
      emit,
      fs: (): Record<string, unknown> => ({ readText: () => Promise.reject(new Error('没有')) }),
      effect: (fn: () => void): void => {
        fn();
      },
    };
    const dispose = applyBridge(ctx, {
      pluginDir: 'C:/fake/gemini-bridge',
      connectorSaveDir: 'C:/fake/save',
    });
    try {
      listeners.get('gemini-bridge/command')?.({ op: 'ask', requestId: 'r1' });
      const state = states.at(-1)?.inner;
      expect(state?.['ok']).toBe(false);
      expect(String(state?.['error'])).toContain('不认识的命令');
      expect(String(state?.['error'])).toContain('换个操作再试');
      expect(String(state?.['error'])).not.toContain('ask');
    } finally {
      dispose?.();
    }
  });
});

describe('会话清理服务端错误文案', () => {
  it('清理脚本没跑成时给日常中文，原始异常不直接给界面', async () => {
    const { states, emit } = captureEmits();
    const ctx = {
      on: (): (() => void) => () => undefined,
      emit,
      fs: (): Record<string, unknown> => ({ readText: () => Promise.resolve('') }),
      effect: (): undefined => undefined,
    };
    const saved = process.env['PAI_CLEAN_SCRIPT'];
    process.env['PAI_CLEAN_SCRIPT'] = 'D:/fake/清理.cjs';
    try {
      await handleSessionCleanupCommand(
        ctx,
        { dataDir: 'D:/fake', pluginDir: 'D:/fake' },
        { op: 'list' },
        { executor: () => Promise.reject(new Error('ENOENT: 找不到脚本')) },
      );
      const state = states.at(-1)?.inner;
      expect(state?.['message']).toBe('自动清理没跑完；稍后再点一次清理');
      expect(String(state?.['message'])).not.toContain('ENOENT');
      expect(state?.['detail']).toBeUndefined();
    } finally {
      if (saved === undefined) delete process.env['PAI_CLEAN_SCRIPT'];
      else process.env['PAI_CLEAN_SCRIPT'] = saved;
    }
  });
});
