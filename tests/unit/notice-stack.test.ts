// 提示条叠放（t1808）：同时出几条时都进同一个栈、按出现先后从上往下排；没挂栈时照旧原地渲染。
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { NoticeBar } from '../../apps/ui/src/components/status/NoticeBar';
import {
  inNoticeStack,
  insideRaisedLayer,
  NOTICE_STACK_LAYER,
  noticeStackReach,
  RAISED_LAYER_MIN,
  type LayerStyle,
} from '../../apps/ui/src/components/status/NoticeStack';
import { widthBesideDrawer } from '../../apps/ui/src/components/status/notice-placement';

// 根目录没装 React：静态渲染用界面那份 react / react-dom（和单测里 react 别名指的是同一份）。
// 元素的类型借 inNoticeStack 的参数类型来写，根目录不用另装 React 的类型。
type UiNode = Parameters<typeof inNoticeStack>[0];
const requireFromUi = createRequire(new URL('../../apps/ui/package.json', import.meta.url));
const { createElement } = requireFromUi('react') as {
  createElement: (
    type: unknown,
    props: Record<string, unknown> | null,
    ...children: unknown[]
  ) => UiNode;
};
const { renderToStaticMarkup } = requireFromUi('react-dom/server') as {
  renderToStaticMarkup: (element: unknown) => string;
};

const root = new URL('../../', import.meta.url);
const read = (file: string): string => readFileSync(new URL(file, root), 'utf8');

/** 取一条 CSS 规则的花括号里那段；选择器要整行写在规则开头。 */
function block(css: string, selector: string): string {
  const start = css.indexOf(`\n${selector} {`);
  expect(start, `找不到 ${selector}`).toBeGreaterThanOrEqual(0);
  const open = css.indexOf('{', start);
  return css.slice(open + 1, css.indexOf('}', open));
}

const PORTAL = Symbol.for('react.portal');

interface PortalLike {
  readonly $$typeof: symbol;
  readonly containerInfo: unknown;
  readonly children: unknown;
}

describe('提示条进栈', () => {
  it('两条提示条都经门户进同一个栈，各带各的内容', () => {
    const stack = { nodeType: 1 } as unknown as Element;
    const first = createElement('div', { className: 'app-notice' }, '派活已暂停');
    const second = createElement('div', { className: 'app-notice' }, '已恢复派活');
    const placed = [
      inNoticeStack(first, stack),
      inNoticeStack(second, stack),
    ] as unknown as PortalLike[];
    for (const portal of placed) {
      expect(portal.$$typeof).toBe(PORTAL);
      expect(portal.containerInfo).toBe(stack);
    }
    expect(placed.map((portal) => portal.children)).toEqual([first, second]);
  });

  it('没挂栈时原地渲染，样子和以前一样', () => {
    const node = createElement('div', null, '原地');
    expect(inNoticeStack(node, null)).toBe(node);
    const html = renderToStaticMarkup(
      createElement(NoticeBar, {
        className: 'dispatch-pause-notice',
        text: '派活已暂停',
        role: 'status',
        onClose: () => undefined,
      }),
    );
    expect(html).toBe(
      '<div class="app-notice dispatch-pause-notice" role="status">' +
        '<span class="app-notice-text">派活已暂停</span>' +
        '<button type="button" class="link-btn app-notice-close">关上</button></div>',
    );
  });

  it('长在盖住中栏的层里（弹窗、抽屉、整页，z 从 --z-sticky 起）的留在原地，主界面里的进栈', () => {
    const plain: LayerStyle = { role: null, position: 'static', zIndex: 'auto' };
    const column: LayerStyle = { role: null, position: 'relative', zIndex: 'auto' };
    const statusbar: LayerStyle = { role: null, position: 'absolute', zIndex: '1' };
    // 宽窗口的左右栏、窗口本身：没盖住中栏，进栈。
    expect(insideRaisedLayer([plain, column, statusbar])).toBe(false);
    expect(
      insideRaisedLayer([{ role: null, position: 'fixed', zIndex: String(RAISED_LAYER_MIN - 1) }]),
    ).toBe(false);
    // 栈本身那一档（--z-toast）比整页高，长在同档的层里也不往栈里挪。
    expect(
      insideRaisedLayer([{ role: null, position: 'fixed', zIndex: String(NOTICE_STACK_LAYER) }]),
    ).toBe(true);
    // 弹窗：留在弹窗里，不然被遮罩盖住、点不到也读不到。
    expect(insideRaisedLayer([plain, { role: 'dialog', position: 'fixed', zIndex: '301' }])).toBe(
      true,
    );
    expect(insideRaisedLayer([{ role: 'alertdialog', position: 'static', zIndex: 'auto' }])).toBe(
      true,
    );
    // 窄窗口的抽屉（--z-drawer 200）、整页的设置和插件页（--z-sticky 100 起）：留在那层里。
    expect(insideRaisedLayer([plain, { role: null, position: 'fixed', zIndex: '200' }])).toBe(true);
    expect(
      insideRaisedLayer([{ role: null, position: 'fixed', zIndex: String(RAISED_LAYER_MIN) }]),
    ).toBe(true);
    // 没定位的元素写了 z-index 也不起作用，不算。
    expect(insideRaisedLayer([{ role: null, position: 'static', zIndex: '500' }])).toBe(false);
  });
});

describe('栈的样子', () => {
  const css = read('apps/ui/src/styles/workspace.css');

  it('栈贴在状态栏上方 8、水平居中、从上往下排、间距 8，本身不挡鼠标', () => {
    const stack = block(css, '.notice-stack');
    expect(stack).toContain('position: fixed;');
    expect(stack).toContain('left: 0;');
    expect(stack).toContain('right: 0;');
    expect(stack).toContain('bottom: calc(var(--statusbar-height) + var(--space-2));');
    expect(stack).toContain('z-index: var(--z-toast);');
    // 常量和令牌是同一个数：栈在抽屉之上、弹窗之下。
    expect(read('apps/ui/src/styles/tokens.css')).toContain(`--z-toast: ${NOTICE_STACK_LAYER};`);
    expect(read('apps/ui/src/styles/tokens.css')).toContain(`--z-sticky: ${RAISED_LAYER_MIN};`);
    expect(stack).toContain('display: flex;');
    // 从上往下排：后挂上的排在后面，也就贴近状态栏。
    expect(stack).toContain('flex-direction: column;');
    expect(stack).not.toContain('column-reverse');
    expect(stack).toContain('align-items: center;');
    expect(stack).toContain('gap: var(--space-2);');
    expect(stack).toContain('pointer-events: none;');
  });

  it('进了栈的提示条不再各自固定定位，自己能点', () => {
    const inStack = block(css, '.notice-stack > .app-notice');
    expect(inStack).toContain('position: static;');
    expect(inStack).toContain('transform: none;');
    expect(inStack).toContain('pointer-events: auto;');
  });

  it('没进栈的提示条照旧贴在状态栏上方 8、居中，和进栈后单独一条时一样', () => {
    const notice = block(css, '.app-notice');
    expect(notice).toContain('position: fixed;');
    expect(notice).toContain('left: 50%;');
    expect(notice).toContain('bottom: calc(var(--statusbar-height) + var(--space-2));');
    expect(notice).toContain('transform: translateX(-50%);');
    expect(notice).toContain('max-width: min(480px, calc(100vw - 32px));');
  });
});

describe('窗口里只挂一个栈', () => {
  it('App 挂一次栈，命令失败那条也进栈', () => {
    const app = read('apps/ui/src/App.tsx');
    expect(app.match(/<NoticeStack \/>/g)).toHaveLength(1);
    expect(app).toMatch(/<InNoticeStack>\s*<CommandFailureBanner/);
  });
});

describe('右栏抽屉开着时让开（t2064）', () => {
  const drawer = { left: 704, top: 40, width: 320, height: 732 };

  it('栈伸进抽屉时右边收到抽屉左边缘', () => {
    // 1024 宽中档：输入框框子 355 起、宽 586，右端 941 伸进抽屉 237。
    expect(widthBesideDrawer(355, 586, drawer)).toBe(704 - 355);
    expect(355 + widthBesideDrawer(355, 586, drawer)).toBeLessThanOrEqual(drawer.left);
  });

  it('抽屉关着、没有抽屉、或栈本来就在抽屉左边时宽度不变', () => {
    expect(widthBesideDrawer(355, 586, null)).toBe(586);
    expect(widthBesideDrawer(355, 586, { ...drawer, width: 0 })).toBe(586);
    expect(widthBesideDrawer(100, 500, drawer)).toBe(500);
  });

  it('抽屉盖过栈的左边时宽度归 0，不出负数', () => {
    expect(widthBesideDrawer(800, 200, drawer)).toBe(0);
  });
});

describe('整页底边让开提示条（t2075）', () => {
  it('没有提示条时是 0，整页不让', () => {
    expect(noticeStackReach(null, 800)).toBe(0);
  });

  it('有提示条时是那一摞上沿再往上 8 离窗底的高度', () => {
    // 窗高 800、状态栏 28、提示条贴状态栏上方 8、高 44：上沿 720，整页底边要让 88
    expect(noticeStackReach({ left: 300, top: 720, width: 400, height: 44 }, 800)).toBe(88);
  });

  it('样式里三种整页的底边都跟着这个变量让', () => {
    const layout = read('apps/ui/src/styles/layout.css');
    expect(layout).toContain(
      'border-bottom: max(var(--statusbar-height), var(--notice-stack-reach)) solid var(--c-canvas);',
    );
    expect(layout).toContain('calc(var(--notice-stack-reach) - var(--statusbar-height))');
    expect(layout).toContain('border-bottom: var(--notice-stack-reach) solid var(--c-canvas);');
    expect(read('apps/ui/src/styles/tokens.css')).toContain('--notice-stack-reach: 0px;');
  });
});
