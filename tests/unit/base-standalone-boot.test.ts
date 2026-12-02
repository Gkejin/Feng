import { hostname, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { taskMcpPipeNameForDataRoot } from '@feng/contracts';
import { baseChildEnv } from './base-standalone-boot';

/** 和基座、命令行、MCP 算管道名用的同一份身份。 */
function identity(): string {
  return `${hostname()}\\${userInfo().username}`;
}

/** 测试自己造的临时数据文件夹：只拿来算名字，不读不写。 */
const TEMP_DATA_ROOT = join(tmpdir(), 'feng-基座测试数据');

describe('测试起基座的环境变量', () => {
  it('外层带着 FENG_DATA_DIR 时，起的基座管道名不是按这个文件夹算出来的', () => {
    const env = baseChildEnv({ inherited: { PATH: '/bin', FENG_DATA_DIR: TEMP_DATA_ROOT } });
    // 不继承数据文件夹：基座照 --data-dir（临时目录）算管道名、写地址文件。
    expect(env['FENG_DATA_DIR']).toBeUndefined();
    expect(env['PATH']).toBe('/bin');
    const pipe = env['FENG_MCP_PIPE'];
    expect(typeof pipe).toBe('string');
    expect(pipe).not.toBe('');
    // 关键：管道名不等于按这个数据文件夹算出来的那个，测试基座不会占掉真的任务中心管道。
    expect(pipe).not.toBe(taskMcpPipeNameForDataRoot(identity(), TEMP_DATA_ROOT));
  });

  it('外层带着 FENG_MCP_PIPE 时也换掉：不去抢外层会话正在用的那条管道', () => {
    const outer = '\\\\.\\pipe\\feng-外层会话的管道';
    const env = baseChildEnv({
      inherited: { FENG_MCP_PIPE: outer, FENG_DATA_DIR: TEMP_DATA_ROOT },
    });
    expect(env['FENG_MCP_PIPE']).not.toBe(outer);
  });

  it('每个基座一个管道名：同一个文件里起两个也不互抢', () => {
    const first = baseChildEnv({ inherited: {} });
    const second = baseChildEnv({ inherited: {} });
    expect(first['FENG_MCP_PIPE']).not.toBe(second['FENG_MCP_PIPE']);
  });

  it('调用方显式给了管道名就用调用方的', () => {
    const mine = '\\\\.\\pipe\\feng-这条用例自己的';
    const env = baseChildEnv({
      inherited: { FENG_MCP_PIPE: '\\\\.\\pipe\\feng-外层会话的管道' },
      env: { FENG_MCP_PIPE: mine },
    });
    expect(env['FENG_MCP_PIPE']).toBe(mine);
  });
});
