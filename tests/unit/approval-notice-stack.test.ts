// 新待批准提示进提示条栈（t1977）：栈里已有别的提示时再来一条新待批准，两条都在栈里上下排开，「去批准」不被盖住。
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { inNoticeStack } from '../../apps/ui/src/components/status/NoticeStack';

type UiNode = Parameters<typeof inNoticeStack>[0];
const requireFromUi = createRequire(new URL('../../apps/ui/package.json', import.meta.url));
const { createElement } = requireFromUi('react') as {
  createElement: (
    type: unknown,
    props: Record<string, unknown> | null,
    ...children: unknown[]
  ) => UiNode;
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

describe('新待批准提示进栈', () => {
  it('栈里已有一条提示时再来新待批准：两条经门户进同一个栈，先来的在上', () => {
    const stack = { nodeType: 1 } as unknown as Element;
    const busy = createElement(
      'div',
      { className: 'app-notice' },
      '快捷键 Ctrl + Shift + Space 被别的软件占用了',
    );
    const approval = createElement(
      'div',
      { className: 'approval-notice', role: 'status' },
      '有 2 件新的待批准',
    );
    const placed = [
      inNoticeStack(busy, stack),
      inNoticeStack(approval, stack),
    ] as unknown as PortalLike[];
    for (const portal of placed) {
      expect(portal.$$typeof).toBe(PORTAL);
      expect(portal.containerInfo).toBe(stack);
    }
    expect(placed.map((portal) => portal.children)).toEqual([busy, approval]);
  });

  it('新待批准提示用宿主的 NoticeFrame 包着，类名和读屏角色不变', () => {
    const source = read('plugins/approvals/client/ui/NewApprovalNotice.tsx');
    expect(source).toContain('<NoticeFrame className="approval-notice" role="status">');
    expect(source).not.toContain('<div className="approval-notice"');
    expect(read('apps/ui/src/host/index.ts')).toContain(
      "export { NoticeFrame } from '../components/status/NoticeStack';",
    );
  });

  it('进了栈不再自己固定定位、不再自己居中挪位，自己能点；栈外照旧贴状态栏上方', () => {
    const css = read('plugins/approvals/client/ui/approvals.css');
    const inStack = block(css, '.notice-stack > .approval-notice');
    expect(inStack).toContain('position: static;');
    expect(inStack).toContain('transform: none;');
    expect(inStack).toContain('pointer-events: auto;');
    const alone = block(css, '.approval-notice');
    expect(alone).toContain('position: fixed;');
    expect(alone).toContain('bottom: calc(var(--statusbar-height) + var(--space-2));');
  });
});
