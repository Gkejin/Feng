// 覆盖：风命令行连任务中心的桥在风重启后自动重连、交回正文里明写的提交号怎么认。
import { describe, expect, it } from 'vitest';
import { commitsNamedIn, reconnectingTaskBridge, type TaskPipeLink } from './cli.ts';

/** 假管道：记下发过的命令，按需报断开或没回话。 */
function fakeLink(name: string, options: { closed?: boolean; fail?: string } = {}) {
  const sent: unknown[] = [];
  let closed = options.closed ?? false;
  const link: TaskPipeLink & { sent: unknown[]; name: string } = {
    name,
    sent,
    sendCommand(command: unknown) {
      if (options.fail !== undefined) return Promise.reject(new Error(options.fail));
      sent.push(command);
      return Promise.resolve({ via: name });
    },
    close() {
      closed = true;
    },
    isClosed: () => closed,
  };
  return link;
}

describe('风重启后任务中心桥自动重连', () => {
  it('管道没断就一直用原来那根，不重连', async () => {
    const first = fakeLink('旧');
    let reconnects = 0;
    const bridge = reconnectingTaskBridge(first, () => {
      reconnects += 1;
      return Promise.resolve(fakeLink('新'));
    });
    await bridge.sendCommand({ n: 1 });
    await bridge.sendCommand({ n: 2 });
    expect(reconnects).toBe(0);
    expect(first.sent).toHaveLength(2);
  });

  it('管道已断（风重启过）：下一条命令先按地址文件重连，再从新管道发', async () => {
    const first = fakeLink('旧', { closed: true });
    const second = fakeLink('新');
    const bridge = reconnectingTaskBridge(first, () => Promise.resolve(second));
    await expect(bridge.sendCommand({ action: 'submit' })).resolves.toEqual({ via: '新' });
    expect(first.sent).toHaveLength(0);
    expect(second.sent).toEqual([{ action: 'submit' }]);
  });

  it('上一条命令没回话：这条照报错，下一条先重连', async () => {
    const first = fakeLink('旧', { fail: '风没回这条任务中心命令（等了 30 秒）' });
    const second = fakeLink('新');
    let reconnects = 0;
    const bridge = reconnectingTaskBridge(first, () => {
      reconnects += 1;
      return Promise.resolve(second);
    });
    await expect(bridge.sendCommand({ n: 1 })).rejects.toThrow('风没回');
    await expect(bridge.sendCommand({ n: 2 })).resolves.toEqual({ via: '新' });
    expect(reconnects).toBe(1);
  });

  it('重连不上（风还没起来）：照旧用原来那根，报错交给调用方隔一会儿重试', async () => {
    const first = fakeLink('旧', { closed: true, fail: '风关了，管道断了' });
    const bridge = reconnectingTaskBridge(first, () => Promise.resolve(undefined));
    await expect(bridge.sendCommand({ n: 1 })).rejects.toThrow('管道断了');
  });
});

describe('交回正文里明写的提交号', () => {
  it('认「提交号：」「提交」「commit」后面紧跟的那串，统一小写去重', () => {
    expect(commitsNamedIn('提交号：db2bd35（4 个文件，228 插入 1 删除）')).toEqual(['db2bd35']);
    expect(commitsNamedIn('提交 ABCDEF1 已推到主仓；commit abcdef1')).toEqual(['abcdef1']);
    expect(commitsNamedIn('commit 0123456789abcdef0123456789abcdef01234567')).toEqual([
      '0123456789abcdef0123456789abcdef01234567',
    ]);
    expect(commitsNamedIn('提交号：`a1b2c3d`')).toEqual(['a1b2c3d']);
  });

  it('没跟编号、文件名里的十六进制、别处提到的哈希都不算', () => {
    expect(commitsNamedIn('提交号：无（只读件，HEAD 仍为 de461aa3277a）')).toEqual([]);
    expect(commitsNamedIn('改了 src/a1234567.ts，提交了 3 个文件')).toEqual([]);
    expect(commitsNamedIn('基线 915a4ec 之后没别的改动')).toEqual([]);
  });
});
