import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { clearStartupStage, parseErrorLocation, writeStartupStage } from './startup-stage';

let dataDir = '';

afterEach(() => {
  if (dataDir !== '') {
    rmSync(dataDir, { recursive: true, force: true });
    dataDir = '';
  }
});

describe('基座启动阶段文件', () => {
  it('按阶段写入四项字段', () => {
    dataDir = mkdtempSync(join(tmpdir(), 'startup-stage-'));
    const file = join(dataDir, '启动阶段.json');
    writeStartupStage(file, '读设置');
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      stage: '读设置',
      message: '',
      file: '',
      line: 0,
    });
  });

  it('出错时取堆栈里第一处项目代码的文件和行', () => {
    dataDir = mkdtempSync(join(tmpdir(), 'startup-stage-error-'));
    const file = join(dataDir, '启动阶段.json');
    const error = new Error('插件清单读坏了');
    error.stack = [
      'Error: 插件清单读坏了',
      '    at Module._compile (node:internal/modules/cjs/loader:123:4)',
      '    at loadModule (D:\\repo\\node_modules\\some-lib\\index.js:9:2)',
      '    at loadAll (D:\\repo\\apps\\base\\src\\main.ts:221:11)',
      '    at main (D:/repo/apps/base/src/main.ts:430:5)',
    ].join('\n');
    writeStartupStage(file, '装插件', error);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      stage: '装插件',
      message: '插件清单读坏了',
      file: 'D:/repo/apps/base/src/main.ts',
      line: 221,
    });
    expect(parseErrorLocation(error.stack)).toEqual({
      file: 'D:/repo/apps/base/src/main.ts',
      line: 221,
    });
  });

  it('握手成功后清掉阶段文件', () => {
    dataDir = mkdtempSync(join(tmpdir(), 'startup-stage-clear-'));
    const file = join(dataDir, '启动阶段.json');
    writeStartupStage(file, '启动基座');
    clearStartupStage(file);
    expect(() => readFileSync(file, 'utf8')).toThrow();
  });
});
