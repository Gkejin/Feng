import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  createTaskHandoffHost,
  type TaskHandoffHost,
} from '../../apps/shell/src/task-handoff-host';

const root = resolve('D:/选中的资料包');

function setup(
  overrides: {
    links?: ReadonlySet<string>;
    now?: () => number;
    sessionTimeoutMs?: number;
    renderRunState?: (sessionId: string) => Promise<unknown>;
  } = {},
) {
  const links = overrides.links ?? new Set<string>();
  const written: { path: string; text: string }[] = [];
  const copied: { from: string; to: string }[] = [];
  const opened: string[] = [];
  const revealed: string[] = [];
  const pasted: string[] = [];
  const showOpenDialog = vi.fn(() => Promise.resolve({ canceled: false, filePaths: [root] }));
  const fs = {
    realpath: vi.fn((path: string) => Promise.resolve(path)),
    lstat: vi.fn((path: string) => Promise.resolve({ isSymbolicLink: () => links.has(path) })),
    mkdir: vi.fn(() => Promise.resolve(undefined)),
    writeFile: vi.fn((path: string, text: string) => {
      written.push({ path, text });
      return Promise.resolve();
    }),
    copyFile: vi.fn((from: string, to: string) => {
      copied.push({ from, to });
      return Promise.resolve();
    }),
  };
  const validator = vi.fn((id: string) =>
    id === 't1:src/a.ts'
      ? Promise.resolve(resolve('D:/工作目录', 'src/a.ts'))
      : Promise.reject(new Error('文件不在清单里')),
  );
  const taskSnapshot = vi.fn((taskId: string) =>
    Promise.resolve(taskId === 't1' ? { lastSessionId: '会话-1' } : null),
  );
  const renderRunState =
    overrides.renderRunState ??
    vi.fn((sessionId: string) => Promise.resolve({ messages: [sessionId] }));
  const clipboard = {
    writeText: vi.fn((text: string) => {
      pasted.push(text);
    }),
  };
  const openPath = vi.fn((path: string) => {
    opened.push(path);
  });
  const showItemInFolder = vi.fn((path: string) => {
    revealed.push(path);
  });
  const host = createTaskHandoffHost({
    dialog: { showOpenDialog },
    fs,
    validator,
    taskSnapshot,
    renderRunState,
    clipboard,
    openPath,
    showItemInFolder,
    now: overrides.now ?? (() => 1000),
    randomToken: () => 'tok',
    sessionTimeoutMs: overrides.sessionTimeoutMs,
  });
  return {
    host,
    showOpenDialog,
    fs,
    validator,
    written,
    copied,
    opened,
    revealed,
    pasted,
    openPath,
    showItemInFolder,
    clipboard,
    taskSnapshot,
    renderRunState,
  };
}

async function pick(host: TaskHandoffHost, pluginId = 'task-board') {
  const picked = await host.folder(pluginId, { title: '选个地方' });
  if ('canceled' in picked) throw new Error('测试里不该取消');
  return picked;
}

describe('任务资料包宿底座', () => {
  it('选文件夹只弹 openDirectory + createDirectory，回真实目录和一次性 token', async () => {
    const d = setup();
    const picked = await d.host.folder('task-board', { title: '选个地方' });
    expect(d.showOpenDialog).toHaveBeenCalledWith({
      title: '选个地方',
      properties: ['openDirectory', 'createDirectory'],
    });
    expect(picked).toEqual({ folder: root, token: 'tok' });
  });

  it('写包只写四份固定文档和校验过的产物，成功后打开文件夹', async () => {
    const d = setup();
    const { token } = await pick(d.host);
    const result = await d.host.write('task-board', {
      token,
      documents: { '任务卡.md': '# 任务', '会话.md': '# 会话' },
      files: [
        { taskId: 't1', relative: 'src/a.ts' },
        { taskId: 't1', relative: 'src/b.ts' },
      ],
    });
    expect(result).toEqual({ folder: root, copied: ['src/a.ts'], missing: ['src/b.ts'] });
    expect(d.written).toEqual([
      { path: resolve(root, '任务卡.md'), text: '# 任务' },
      { path: resolve(root, '会话.md'), text: '# 会话' },
    ]);
    expect(d.copied).toEqual([
      { from: resolve('D:/工作目录', 'src/a.ts'), to: resolve(root, '产物/src/a.ts') },
    ]);
    expect(d.opened).toEqual([root]);
  });

  it('token 绑插件、一次性、10 分钟过期', async () => {
    const d = setup();
    const { token } = await pick(d.host);
    await expect(d.host.write('别的插件', { token, documents: {}, files: [] })).rejects.toThrow(
      '不是这家插件',
    );
    const expired = setup({
      now: (() => {
        let n = 0;
        return () => (n += 12 * 60 * 1000);
      })(),
    });
    const { token: old } = await pick(expired.host);
    await expect(
      expired.host.write('task-board', { token: old, documents: {}, files: [] }),
    ).rejects.toThrow('过期');
    const reused = setup();
    const { token: once } = await pick(reused.host);
    await reused.host.write('task-board', { token: once, documents: {}, files: [] });
    await expect(
      reused.host.write('task-board', { token: once, documents: {}, files: [] }),
    ).rejects.toThrow('已经用过');
  });

  it('文档只认四个固定键，且内容不能超大', async () => {
    const d = setup();
    const { token } = await pick(d.host);
    await expect(
      d.host.write('task-board', { token, documents: { '别的.md': 'x' }, files: [] }),
    ).rejects.toThrow('不认识');
    const big = setup();
    const { token: bigToken } = await pick(big.host);
    await expect(
      big.host.write('task-board', {
        token: bigToken,
        documents: { '会话.md': 'x'.repeat(2 * 1024 * 1024 + 1) },
        files: [],
      }),
    ).rejects.toThrow('太大');
  });

  it('目标文件是符号链接时拒写，不让写到选中的文件夹外面', async () => {
    const d = setup({ links: new Set([resolve(root, '产物/src/a.ts')]) });
    const { token } = await pick(d.host);
    await expect(
      d.host.write('task-board', {
        token,
        documents: {},
        files: [{ taskId: 't1', relative: 'src/a.ts' }],
      }),
    ).rejects.toThrow('符号链接');
    expect(d.copied).toEqual([]);
  });

  it('读会话只按 taskId 从快照取会话，超时或没有会话回 null', async () => {
    const d = setup();
    await expect(
      d.host.session({ taskId: 't1', sessionId: '插件自己指定的' } as never),
    ).resolves.toEqual({ run: { messages: ['会话-1'] } });
    expect(d.renderRunState).toHaveBeenCalledWith('会话-1');
    await expect(d.host.session({ taskId: '别的' })).resolves.toEqual({ run: null });
    const slow = setup({
      sessionTimeoutMs: 5,
      renderRunState: () => new Promise<unknown>(() => undefined),
    });
    await expect(slow.host.session({ taskId: 't1' })).resolves.toEqual({ run: null });
  });

  it('交付文件动作复用校验器：open/reveal/copyPath，失败回原因', async () => {
    const d = setup();
    await expect(
      d.host.deliveryFile({ taskId: 't1', relative: 'src/a.ts', action: 'open' }),
    ).resolves.toEqual({ ok: true });
    await expect(
      d.host.deliveryFile({ taskId: 't1', relative: 'src/a.ts', action: 'reveal' }),
    ).resolves.toEqual({ ok: true });
    await expect(
      d.host.deliveryFile({ taskId: 't1', relative: 'src/a.ts', action: 'copyPath' }),
    ).resolves.toEqual({ ok: true });
    const source = resolve('D:/工作目录', 'src/a.ts');
    expect(d.openPath).toHaveBeenCalledWith(source);
    expect(d.showItemInFolder).toHaveBeenCalledWith(source);
    expect(d.pasted).toEqual([source]);
    await expect(
      d.host.deliveryFile({ taskId: 't1', relative: 'src/b.ts', action: 'open' }),
    ).resolves.toEqual({ ok: false, reason: '文件不在清单里' });
    await expect(
      d.host.deliveryFile({ taskId: 't1', relative: 'src/a.ts', action: 'drag' } as never),
    ).resolves.toEqual({ ok: false, reason: '不认识这个交付文件动作' });
  });
});
