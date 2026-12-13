import { describe, expect, it } from 'vitest';
import {
  commandTouchesSecretRuntimeAddress,
  isSecretRuntimeAddressPath,
  SECRET_FILE_GUARD_MESSAGE,
} from './secret-file-guard.ts';
import { createReadToolDefinition } from './read.ts';

describe('基座地址文件护栏', () => {
  it('认得出数据/缓存/运行/基座地址.json，正反斜杠都认', () => {
    expect(isSecretRuntimeAddressPath('D:/风/数据/缓存/运行/基座地址.json')).toBe(true);
    expect(isSecretRuntimeAddressPath('D:\\风\\数据\\运行\\基座地址.json')).toBe(true);
    expect(isSecretRuntimeAddressPath('D:/风/数据/运行/别的.json')).toBe(false);
    expect(isSecretRuntimeAddressPath('D:/风/代码/基座地址.json')).toBe(true);
  });

  it('命令里出现地址文件名就拦，普通源码路径不拦', () => {
    expect(commandTouchesSecretRuntimeAddress('Get-Content D:/风/运行/基座地址.json')).toBe(true);
    expect(commandTouchesSecretRuntimeAddress('cat "D:\\风\\运行\\基座地址.json"')).toBe(true);
    expect(
      commandTouchesSecretRuntimeAddress(
        'rg task-mcp-pipe packages/contracts/src/task-mcp-pipe.ts',
      ),
    ).toBe(false);
  });

  it('read 工具在真正打开文件前就拒绝', async () => {
    const tool = createReadToolDefinition(process.cwd());
    await expect(
      tool.execute(
        'secret-read',
        { path: 'D:/风/数据/缓存/运行/基座地址.json' },
        undefined,
        undefined,
      ),
    ).rejects.toThrow(SECRET_FILE_GUARD_MESSAGE);
  });
});
