import { describe, expect, it } from 'vitest';
import { dataDirOverride, dataRootFromArgs } from './data-dir';

describe('dataDirOverride', () => {
  it('没设环境变量就不覆盖', () => {
    expect(dataDirOverride({})).toBeNull();
    expect(dataDirOverride({ FENG_DATA_DIR: '   ' })).toBeNull();
  });

  it('设了就用这个目录', () => {
    expect(dataDirOverride({ FENG_DATA_DIR: 'C:\\tmp\\e2e' })).toBe('C:\\tmp\\e2e');
  });
});

describe('dataRootFromArgs', () => {
  it('没带这个参数就回 null', () => {
    expect(dataRootFromArgs([])).toBeNull();
    expect(dataRootFromArgs(['--data-dir', 'C:\\别处'])).toBeNull();
  });

  it('带了 --数据目录= 就用它', () => {
    expect(dataRootFromArgs(['--数据目录=E:\\数据'])).toBe('E:\\数据');
  });

  it('等号后全是空格当没带', () => {
    expect(dataRootFromArgs(['--数据目录=   '])).toBeNull();
  });
});
