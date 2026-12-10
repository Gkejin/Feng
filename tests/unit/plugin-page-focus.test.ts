// 插件整页换页时的焦点（t1980）：页里的组件先拿了焦点就不抢到页名上；没人拿或焦点在页外时页名拿到。
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// 根目录没装 React 的类型：组件文件按变量路径动态载入，根目录类型检查不跟进去（vitest 照常能载）。
type TitleTakesFocus = (
  page: { contains(node: unknown): boolean } | null,
  active: unknown,
) => boolean;
const PLUGIN_PAGE = '../../apps/ui/src/components/plugin-page/PluginPage';
const { titleTakesFocus } = (await import(/* @vite-ignore */ PLUGIN_PAGE)) as {
  titleTakesFocus: TitleTakesFocus;
};

const source = readFileSync(
  new URL('../../apps/ui/src/components/plugin-page/PluginPage.tsx', import.meta.url),
  'utf8',
);

/** 一页和它里面的几个元素：contains 只认这几个。 */
function pageWith(...inside: unknown[]) {
  return { contains: (node: unknown) => inside.includes(node) };
}

describe('插件整页换页时谁拿焦点', () => {
  const editor = { name: '你加的规矩' };
  const outside = { name: '插件中心的「去看看」' };

  it('页里的组件先拿了焦点（记忆页编辑框）：页名不抢', () => {
    expect(titleTakesFocus(pageWith(editor), editor)).toBe(false);
  });

  it('焦点还在页外（刚点的入口）：页名拿到', () => {
    expect(titleTakesFocus(pageWith(editor), outside)).toBe(true);
  });

  it('没人拿着焦点、或页还没挂上：页名拿到', () => {
    expect(titleTakesFocus(pageWith(editor), null)).toBe(true);
    expect(titleTakesFocus(pageWith(editor), undefined)).toBe(true);
    expect(titleTakesFocus(null, editor)).toBe(true);
  });

  it('换页时先问一句再给页名，问的是这一页的外框和当下的焦点', () => {
    expect(source).toContain('if (!titleTakesFocus(root.current, document.activeElement)) return;');
    expect(source).toContain('ref={root}');
  });
});
