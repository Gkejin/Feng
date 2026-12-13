import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Markdown } from './Markdown';
import { isAbsolutePath, looksLikeRelativePath, splitPaths } from './markdown-paths';

const html = (source: string): string => renderToStaticMarkup(createElement(Markdown, { source }));

describe('正文里的本机路径', () => {
  it('切出盘符、两个反斜杠、/ 开头的绝对路径，尾巴上的标点还给文字', () => {
    expect(splitPaths('图在 D:\\项目\\销量图.png，按你说的改了')).toEqual([
      { kind: 'text', value: '图在 ' },
      { kind: 'path', value: 'D:\\项目\\销量图.png' },
      { kind: 'text', value: '，按你说的改了' },
    ]);
    expect(splitPaths('放到 \\\\nas\\共享\\报表.xlsx。')).toEqual([
      { kind: 'text', value: '放到 ' },
      { kind: 'path', value: '\\\\nas\\共享\\报表.xlsx' },
      { kind: 'text', value: '。' },
    ]);
    expect(splitPaths('日志在 /var/log/feng.log')).toEqual([
      { kind: 'text', value: '日志在 ' },
      { kind: 'path', value: '/var/log/feng.log' },
    ]);
  });

  it('网址、分数、只有盘符的不算', () => {
    const allText = (text: string): boolean =>
      splitPaths(text).every((part) => part.kind === 'text');
    expect(allText('看 https://example.com/a/b 就行')).toBe(true);
    expect(allText('占了 1/2，和/或')).toBe(true);
    expect(allText('C:\\ 盘满了')).toBe(true);
  });

  it('整段判断：绝对路径和像相对路径的', () => {
    expect(isAbsolutePath('D:/项目/图.png')).toBe(true);
    expect(isAbsolutePath('/usr/bin/node')).toBe(true);
    expect(isAbsolutePath('npm run build')).toBe(false);
    expect(looksLikeRelativePath('报表/原始.csv')).toBe(true);
    expect(looksLikeRelativePath('src\\index.ts')).toBe(true);
    expect(looksLikeRelativePath('npm run build')).toBe(false);
    expect(looksLikeRelativePath('https://example.com/a.png')).toBe(false);
    expect(looksLikeRelativePath('D:/项目/图.png')).toBe(false);
  });

  it('正文和行内代码里的绝对路径画成能点的按钮，行内代码保留代码样子', () => {
    const body = html('图在 D:\\项目\\销量图.png，也可以看 `D:/项目/原始.csv`。');
    expect(body).toMatch(/<button[^>]*class="md-path"[^>]*>D:\\项目\\销量图\.png<\/button>，/u);
    expect(body).toMatch(
      /<button[^>]*class="md-path"[^>]*><code>D:\/项目\/原始\.csv<\/code><\/button>/u,
    );
  });

  it('代码块里的路径不动；相对路径不成按钮，悬停说明点不开', () => {
    const block = html('```\ncopy D:\\a\\b.png D:\\c\n```');
    expect(block).not.toContain('md-path');
    const relative = html('原始数据在 `报表/原始.csv`');
    expect(relative).not.toContain('<button');
    expect(relative).toContain('class="md-path"');
    expect(relative).toContain('不知道相对哪个文件夹，点不开');
  });

  it('已经是链接的不再包一层', () => {
    expect(html('[打开](https://example.com/D:/x/y.png)')).not.toContain('md-path');
  });
});
