import { describe, expect, it } from 'vitest';
import { splitFrontMatter } from './front-matter';

describe('splitFrontMatter', () => {
  it('把开头 --- 包起来的信息头拿出来，正文从下一行起', () => {
    const text = '---\nname: weekly\ndescription: 周报\n---\n# 周报\n\n正文\n';
    expect(splitFrontMatter(text)).toEqual({
      head: 'name: weekly\ndescription: 周报',
      body: '# 周报\n\n正文\n',
    });
  });

  it('Windows 换行、只有信息头也认', () => {
    expect(splitFrontMatter('---\r\nname: a\r\n---')).toEqual({ head: 'name: a', body: '' });
  });

  it('没有信息头、或 --- 不在第一行，原样当正文', () => {
    expect(splitFrontMatter('# 标题\n---\n')).toEqual({ head: '', body: '# 标题\n---\n' });
    expect(splitFrontMatter('---\n没收尾')).toEqual({ head: '', body: '---\n没收尾' });
  });
});
