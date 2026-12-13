import { describe, expect, it } from 'vitest';
import { isUserPluginViews, userThemeProblem } from './user-extensions';

const good = `:root[data-theme-custom='暖纸'][data-theme='light'] { --c-canvas: #f1ebde; }`;

describe('数据文件夹里的主题能不能用', () => {
  it('选择器带上自己的名字、只放颜色变量的能用；双引号写法也认', () => {
    expect(userThemeProblem('暖纸', good)).toBeNull();
    expect(userThemeProblem('暖纸', good.replace(`'暖纸'`, '"暖纸"'))).toBeNull();
  });

  it('写错的说清原因：名字、@import、从网上拿东西、没带自己的名字', () => {
    expect(userThemeProblem(' 前面有空格', good)).toMatch(/^文件名不能带空格开头/u);
    expect(userThemeProblem('a/b', good)).toMatch(/^文件名不能带/u);
    expect(userThemeProblem('长'.repeat(41), good)).toMatch(/最长 40 个字$/u);
    expect(userThemeProblem('暖纸', `@import url('x.css');\n${good}`)).toBe(
      '不能用 @import：主题只放颜色变量',
    );
    expect(
      userThemeProblem('暖纸', `${good}\nbody { background: url("https://x.dev/a.png"); }`),
    ).toBe('不能从网上加载图片或字体：主题只放颜色变量');
    expect(userThemeProblem('暖纸', `${good}\n@font-face { src: url(//x.dev/f.woff2); }`)).toBe(
      '不能从网上加载图片或字体：主题只放颜色变量',
    );
    expect(userThemeProblem('冷灰', good)).toBe(
      "没写 [data-theme-custom='冷灰'] 这个选择器，套不上去",
    );
  });
});

describe('基座交来的插件清单', () => {
  it('每条有编号、名字和状态才认', () => {
    expect(isUserPluginViews([{ id: 'a', title: '甲', state: 'pending', dir: 'D:/a' }])).toBe(true);
    expect(isUserPluginViews([])).toBe(true);
    expect(isUserPluginViews([{ id: 'a', title: '甲' }])).toBe(false);
    expect(isUserPluginViews([null])).toBe(false);
    expect(isUserPluginViews({ id: 'a' })).toBe(false);
  });
});
