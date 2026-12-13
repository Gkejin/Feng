import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseStartupFailure } from '@feng/contracts';
import {
  STARTUP_FAILURE_FILE_NAME,
  buildStartupFailure,
  clearStartupFailure,
  writeStartupFailure,
} from './startup-failure';

// 临时目录建在系统临时目录里，跑完当场删：测试自己造的东西不留在用户盘上。
let dir = '';

function readRecord(filePath: string) {
  return parseStartupFailure(JSON.parse(readFileSync(filePath, 'utf8')) as unknown);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'feng-startup-failure-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

describe('writeStartupFailure', () => {
  it('握手前出错：写进启动阶段文件，读出阶段、错话和出错的文件行', () => {
    const filePath = join(dir, '启动阶段.json');
    writeStartupFailure(filePath, '启动基座', new Error('设置库打不开'));

    const record = readRecord(filePath);
    expect(record?.stage).toBe('启动基座');
    expect(record?.message).toBe('设置库打不开');
    // 堆栈里第一处项目自己的代码就是这份测试文件，行号 1 起。
    expect(record?.file.endsWith('apps/base/src/startup-failure.test.ts')).toBe(true);
    expect(record?.line).toBeGreaterThan(0);
  });

  it('握手后出错：另写一份失败记录，与阶段文件同目录、互不覆盖', () => {
    const stageFile = join(dir, '启动阶段.json');
    const failureFile = join(dir, STARTUP_FAILURE_FILE_NAME);
    // 握手成功时基座已经把阶段文件删了，那时再出错只剩这份记录。
    writeStartupFailure(failureFile, '装插件', new Error('userPlugins.start() 抛错'));

    expect(existsSync(stageFile)).toBe(false);
    const record = readRecord(failureFile);
    expect(record?.stage).toBe('装插件');
    expect(record?.message).toBe('userPlugins.start() 抛错');
    expect(record?.file.endsWith('apps/base/src/startup-failure.test.ts')).toBe(true);
    // 同目录下只有这一份记录，临时文件没留下。
    expect(readdirSync(dir)).toEqual([STARTUP_FAILURE_FILE_NAME]);
  });

  it('不是 Error 的错也写得出：消息取字符串，没有堆栈位置就留空', () => {
    const filePath = join(dir, '启动阶段.json');
    writeStartupFailure(filePath, '读设置', '数据盘满了');

    expect(readRecord(filePath)).toEqual({
      stage: '读设置',
      message: '数据盘满了',
      file: '',
      line: 0,
    });
  });

  it('重写只留最后一份，临时文件不残留', () => {
    const filePath = join(dir, '启动阶段.json');
    writeStartupFailure(filePath, '读设置', '先这趟的错');
    writeStartupFailure(filePath, '装插件', '后这趟的错');

    expect(readRecord(filePath)?.message).toBe('后这趟的错');
    expect(readdirSync(dir)).toEqual(['启动阶段.json']);
  });
});

describe('buildStartupFailure', () => {
  it('按当前阶段记，错话原样带出', () => {
    expect(buildStartupFailure('装插件', new Error('命令句柄没装上')).stage).toBe('装插件');
    expect(buildStartupFailure('装插件', new Error('命令句柄没装上')).message).toBe(
      '命令句柄没装上',
    );
  });
});

describe('clearStartupFailure', () => {
  it('删掉旧记录；文件本来就不在也不抛', () => {
    const filePath = join(dir, STARTUP_FAILURE_FILE_NAME);
    writeStartupFailure(filePath, '装插件', new Error('上一趟的错'));
    clearStartupFailure(filePath);

    expect(existsSync(filePath)).toBe(false);
    expect(() => {
      clearStartupFailure(filePath);
    }).not.toThrow();
  });
});
