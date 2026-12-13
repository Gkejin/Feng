import { describe, expect, it } from 'vitest';

interface Api {
  commitsIn: (...texts: string[]) => string[];
}

// @ts-expect-error 模块是 .mjs、没有声明文件，按 Api 用它
const api = (await import('../../plugins/task-board/center/submit.mjs')) as unknown as Api;
const { commitsIn } = api;

describe('任务中心：从交回文字里挑提交号', () => {
  it('耗时的毫秒数和裸时间戳不算提交号', () => {
    expect(commitsIn('耗时 1800000 毫秒')).toEqual([]);
    expect(commitsIn('1765000000000')).toEqual([]);
  });

  it('明写「提交号」的纯数字照认', () => {
    expect(commitsIn('提交号：1234567')).toEqual(['1234567']);
    expect(commitsIn('commit 1234567')).toEqual(['1234567']);
  });

  it('含字母的提交号照旧认，括号里的文件数不算', () => {
    expect(commitsIn('提交号：c64c00a（4 个文件）')).toEqual(['c64c00a']);
  });

  it('文件名里的长数字串照旧挑不出', () => {
    expect(commitsIn('改了 src/a1234567.ts')).toEqual([]);
  });
});
