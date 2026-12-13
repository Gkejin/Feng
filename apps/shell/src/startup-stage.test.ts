import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readStartupFailure } from './startup-stage';

let dataDir = '';

afterEach(() => {
  if (dataDir !== '') {
    rmSync(dataDir, { recursive: true, force: true });
    dataDir = '';
  }
});

describe('外壳读启动阶段文件', () => {
  it('文件不存在时按没有失败处理', () => {
    dataDir = mkdtempSync(join(tmpdir(), 'startup-stage-missing-'));
    expect(readStartupFailure(join(dataDir, '启动阶段.json'))).toBeNull();
  });

  it('文件损坏时不抛错，按没有失败处理', () => {
    dataDir = mkdtempSync(join(tmpdir(), 'startup-stage-bad-'));
    const file = join(dataDir, '启动阶段.json');
    writeFileSync(file, '{不是 JSON', 'utf8');
    expect(() => readStartupFailure(file)).not.toThrow();
    expect(readStartupFailure(file)).toBeNull();
  });

  it('合法文件带出阶段、错误与位置', () => {
    dataDir = mkdtempSync(join(tmpdir(), 'startup-stage-ok-'));
    const file = join(dataDir, '启动阶段.json');
    writeFileSync(
      file,
      JSON.stringify({
        stage: '读设置',
        message: '设置库打不开',
        file: 'apps/base/src/data-dir.ts',
        line: 28,
      }),
      'utf8',
    );
    expect(readStartupFailure(file)).toEqual({
      stage: '读设置',
      message: '设置库打不开',
      file: 'apps/base/src/data-dir.ts',
      line: 28,
    });
  });
});
