// 键盘走查 t1686 的前端修复（t1746）：设置页焦点、审批键位读屏、命令面板键位提示、撤回中心关上后焦点回原处。
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApprovalCard } from '../../apps/ui/src/host/contracts/approvals';
import {
  fenceTarget,
  focusReturnTarget,
  handOffFocusReturn,
  HANDED_OPENER_MS,
  pickOpener,
  type FocusReturn,
} from '../../apps/ui/src/components/preview/overlay';
import { PaletteKeys } from '../../apps/ui/src/components/status/CommandPalette';

// 根目录没装 React：静态渲染用界面那份 react / react-dom（和单测里 react 别名指的是同一份）；
// 插件的界面组件按地址动态引入，根 tsconfig 不去解析插件目录里的 react。
const requireFromUi = createRequire(new URL('../../apps/ui/package.json', import.meta.url));
const { createElement } = requireFromUi('react') as {
  createElement: (type: unknown, props: Record<string, unknown>) => unknown;
};
const { renderToStaticMarkup } = requireFromUi('react-dom/server') as {
  renderToStaticMarkup: (element: unknown) => string;
};
const approvalsUi = (file: string): string =>
  new URL(`../../plugins/approvals/client/ui/${file}`, import.meta.url).href;
const { ApprovalSlip } = (await import(approvalsUi('ApprovalSlip.tsx'))) as {
  ApprovalSlip: (props: { card: ApprovalCard; title: string }) => unknown;
};

type Target = { kind: 'card'; approvalId: string } | { kind: 'plan'; taskId: string };
interface GoApproveDeps {
  readonly openApproval: ((approvalId: string) => boolean) | undefined;
  readonly request: (focus: string) => void;
  readonly show: () => void;
  readonly focusSlip: (approvalId: string) => void;
}
const { goApprove } = (await import(approvalsUi('NewApprovalNotice.tsx'))) as {
  goApprove: (target: Target, deps: GoApproveDeps) => void;
};

function element(isConnected = true): FocusReturn {
  return { isConnected, focus: vi.fn() };
}

const BODY = { tag: 'body' };

function card(overrides: Partial<ApprovalCard> = {}): ApprovalCard {
  return {
    approvalId: 'a1',
    queueId: 'q1',
    status: 'pending',
    category: 'execute',
    command: 'npm run build',
    paths: ['D:/项目/dist'],
    workCopy: 'D:/项目',
    reversible: true,
    why: '要出一版给你看',
    ifNot: '这一版就出不来',
    alternative: '你自己在终端跑',
    memberId: 'feng',
    conversationId: 's1',
    toolCallId: 't1',
    title: '出一版',
    reason: '',
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

describe('撤回中心等经命令面板打开的浮层：关上后焦点回原处', () => {
  afterEach(() => handOffFocusReturn(null));

  it('打开那一刻：焦点在元素上就记它；落在页面本身不算打开者', () => {
    const button = element();
    expect(pickOpener(button, BODY, 1000)).toBe(button);
    expect(pickOpener(BODY as unknown as FocusReturn, BODY, 1000)).toBeNull();
    expect(pickOpener(null, BODY, 1000)).toBeNull();
  });

  it('命令面板执行命令时交过来的「打开面板前的焦点」优先，过了时限或已经卸下就不认', () => {
    const composer = element();
    const paletteInput = element();
    handOffFocusReturn(composer, 1000);
    expect(pickOpener(paletteInput, BODY, 1000 + HANDED_OPENER_MS)).toBe(composer);
    // StrictMode 下初值会算两遍：交过来的不被第一遍吃掉。
    expect(pickOpener(null, BODY, 1000 + HANDED_OPENER_MS)).toBe(composer);
    expect(pickOpener(paletteInput, BODY, 1001 + HANDED_OPENER_MS)).toBe(paletteInput);
    handOffFocusReturn(element(false), 1000);
    expect(pickOpener(paletteInput, BODY, 1000)).toBe(paletteInput);
  });

  it('关上时：打开者还在就还它，已经卸下就退到当前对话的输入框，都没有就不动', () => {
    const opener = element();
    const composer = element();
    expect(focusReturnTarget(opener, composer)).toBe(opener);
    expect(focusReturnTarget(element(false), composer)).toBe(composer);
    expect(focusReturnTarget(null, composer)).toBe(composer);
    expect(focusReturnTarget(element(false), element(false))).toBeNull();
    expect(focusReturnTarget(null, null)).toBeNull();
  });
});

describe('设置页开着时焦点不往背后跑', () => {
  it('Shift+Tab 出了第一项回最后一项，Tab 出了最后一项回第一项，从外面落到背后的回搜索框', () => {
    expect(fenceTarget('before')).toBe('last');
    expect(fenceTarget('after')).toBe('first');
    expect(fenceTarget('outside')).toBe('default');
  });
});

describe('命令面板底下那行键位提示读屏念得到', () => {
  it('不再整行藏起来：有 id 给搜索框指过来，箭头那行藏、另给一句整话', () => {
    const html = renderToStaticMarkup(PaletteKeys({ id: 'palette-keys' }));
    expect(html).toMatch(/^<p class="command-palette-keys" id="palette-keys">/u);
    expect(html).toContain('<span aria-hidden="true">↑↓ 选 · 回车打开 · Esc 关闭</span>');
    expect(html).toContain('<span class="sr-only">上下方向键选，回车打开，Esc 关闭</span>');
  });
});

describe('审批签条的快捷键看得见、读屏念得到', () => {
  it('允许和不允许按钮带 aria-keyshortcuts，键位用键帽写在按钮上，按钮名不变', () => {
    const html = renderToStaticMarkup(
      createElement(ApprovalSlip, { card: card(), title: '出一版' }),
    );
    expect(html).toMatch(
      /<button[^>]*data-approve="true"[^>]*aria-keyshortcuts="Alt\+A"[^>]*>允许执行<span class="keycaps" aria-hidden="true"><kbd class="keycap" aria-hidden="true">Alt<\/kbd><kbd class="keycap" aria-hidden="true">A<\/kbd><\/span><\/button>/u,
    );
    expect(html).toMatch(
      /<button[^>]*data-safe-action="true"[^>]*aria-keyshortcuts="Alt\+R"[^>]*>不允许<span class="keycaps" aria-hidden="true"><kbd class="keycap" aria-hidden="true">Alt<\/kbd><kbd class="keycap" aria-hidden="true">R<\/kbd><\/span><\/button>/u,
    );
    // 悬停提示里不再重复键位。
    expect(html).not.toMatch(/title="Alt\+/u);
  });

  it('问问题的卡按钮叫「同意」「不同意」，键位照样写上', () => {
    const html = renderToStaticMarkup(
      createElement(ApprovalSlip, { card: card({ category: 'question' }), title: '要不要出一版' }),
    );
    expect(html).toContain(
      '同意<span class="keycaps" aria-hidden="true"><kbd class="keycap" aria-hidden="true">Alt</kbd><kbd class="keycap" aria-hidden="true">A</kbd></span>',
    );
    expect(html).toContain(
      '不同意<span class="keycaps" aria-hidden="true"><kbd class="keycap" aria-hidden="true">Alt</kbd><kbd class="keycap" aria-hidden="true">R</kbd></span>',
    );
  });
});

describe('「有新的待批准」点「去批准」焦点落到签条的安全按钮', () => {
  function deps(opened: boolean | undefined) {
    return {
      openApproval: opened === undefined ? undefined : vi.fn(() => opened),
      request: vi.fn(),
      show: vi.fn(),
      focusSlip: vi.fn(),
    };
  }

  it('卡：签条在眼前当场给焦点，再交任务中心跳过去（别的对话里的卡也到得了）', () => {
    const fake = deps(true);
    goApprove({ kind: 'card', approvalId: 'a1' }, fake);
    expect(fake.focusSlip).toHaveBeenCalledWith('a1');
    expect(fake.openApproval).toHaveBeenCalledWith('a1');
    expect(fake.request).not.toHaveBeenCalled();
  });

  it('任务中心没装或没办到：在时间线里定位那张卡，时间线把焦点给「不允许」', () => {
    for (const fake of [deps(undefined), deps(false)]) {
      goApprove({ kind: 'card', approvalId: 'a2' }, fake);
      expect(fake.request).toHaveBeenCalledWith('approval:a2');
      expect(fake.show).toHaveBeenCalledTimes(1);
    }
  });

  it('计划：在时间线里定位那份计划', () => {
    const fake = deps(true);
    goApprove({ kind: 'plan', taskId: 't9' }, fake);
    expect(fake.focusSlip).not.toHaveBeenCalled();
    expect(fake.openApproval).not.toHaveBeenCalled();
    expect(fake.request).toHaveBeenCalledWith('plan:t9');
    expect(fake.show).toHaveBeenCalledTimes(1);
  });
});
