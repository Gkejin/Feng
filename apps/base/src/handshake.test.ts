import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildHandshakeMessage,
  buildRuntimeAddress,
  removeRuntimeAddress,
  sendHandshake,
  writeRuntimeAddress,
} from './handshake';
import { fileURLToPath } from 'node:url';
import { BASE_VERSION } from './version';

const repoVersion = (
  JSON.parse(
    readFileSync(fileURLToPath(new URL('../../../package.json', import.meta.url)), 'utf8'),
  ) as { version: string }
).version;

let dir = '';

afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(process, 'parentPort');
  if (dir !== '') {
    rmSync(dir, { recursive: true, force: true });
    dir = '';
  }
});

describe('握手消息', () => {
  it('token 只在给主进程的消息里', () => {
    expect(buildHandshakeMessage(52134, 'abc123')).toEqual({
      type: 'handshake',
      version: BASE_VERSION,
      port: 52134,
      token: 'abc123',
      startMode: 'normal',
      skippedPlugins: [],
      startModeReason: '',
      lastGoodAt: '',
      storeRecovery: null,
    });
  });

  it('坏库恢复过就把备份路径和时刻报给壳', () => {
    const storeRecovery = {
      restoredFrom: 'D:/数据/设置/备份/settings-2026-12-04T10-00-00-123Z.db',
      at: 7,
    };
    const message = buildHandshakeMessage(52134, 'abc123', {
      startMode: 'normal',
      skippedPlugins: [],
      storeRecovery,
    });

    expect(message.storeRecovery).toEqual(storeRecovery);
  });

  it('跳过清单带中文名一起报给壳', () => {
    const message = buildHandshakeMessage(52134, 'abc123', {
      startMode: 'safe',
      skippedPlugins: [{ id: 'task-board', title: '任务看板' }],
    });

    expect(message.startMode).toBe('safe');
    expect(message.skippedPlugins).toEqual([{ id: 'task-board', title: '任务看板' }]);
  });

  it('sendHandshake 只走 parentPort，不写 stdout', () => {
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const post = vi.fn();
    Object.defineProperty(process, 'parentPort', {
      value: { postMessage: post },
      configurable: true,
    });

    sendHandshake(52134, 'abc123');
    expect(write).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledWith(buildHandshakeMessage(52134, 'abc123'));
  });
});

describe('运行时地址文件', () => {
  it('带端口、令牌、进程号、版本和起来的时间', () => {
    const address = buildRuntimeAddress(52134, 'abc123');
    expect(address.port).toBe(52134);
    expect(address.token).toBe('abc123');
    expect(address.pid).toBe(process.pid);
    expect(address.version).toBe(BASE_VERSION);
    expect(address.version).toBe(repoVersion);
    expect(Number.isNaN(Date.parse(address.startedAt))).toBe(false);
  });

  it('档位、跳过清单和备份恢复写进地址文件，接管时才有得读', () => {
    const address = buildRuntimeAddress(52134, 'abc123', '', undefined, {
      startMode: 'safe',
      skippedPlugins: [{ id: 'chat', title: '对话' }],
      startModeReason: '按安全模式启动',
      lastGoodAt: '2026-11-20T06:03:00.000Z',
      storeRecovery: null,
    });
    expect(address.startMode).toBe('safe');
    expect(address.skippedPlugins).toEqual([{ id: 'chat', title: '对话' }]);
    expect(address.startModeReason).toBe('按安全模式启动');
    expect(address.lastGoodAt).toBe('2026-11-20T06:03:00.000Z');
    expect(address.storeRecovery).toBeNull();
  });

  it('目录没有就建，先写临时文件再改名，读到的是一整份 JSON', () => {
    dir = mkdtempSync(join(tmpdir(), 'runtime-address-'));
    const file = join(dir, '运行', '基座地址.json');
    const address = buildRuntimeAddress(52134, 'abc123');
    writeRuntimeAddress(file, address);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(address);
    // 临时文件改完名就不留在目录里。
    expect(readdirSync(join(dir, '运行'))).toEqual(['基座地址.json']);
    // 再写一次覆盖旧的（改名时目标已存在），换的是端口。
    writeRuntimeAddress(file, buildRuntimeAddress(52135, 'def456'));
    expect((JSON.parse(readFileSync(file, 'utf8')) as { port: number }).port).toBe(52135);
  });

  it('删掉地址文件，重复删也不报错', () => {
    dir = mkdtempSync(join(tmpdir(), 'runtime-address-remove-'));
    const file = join(dir, '运行', '基座地址.json');
    writeRuntimeAddress(file, buildRuntimeAddress(52134, 'abc123'));
    removeRuntimeAddress(file);
    expect(() => readFileSync(file, 'utf8')).toThrow();
    expect(() => removeRuntimeAddress(file)).not.toThrow();
  });
});
