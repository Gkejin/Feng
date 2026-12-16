import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FoldLabel, FoldToggle } from './Fold';
import { Keycaps } from './Keycaps';
import { MemberAvatar } from './MemberAvatar';

describe('折叠行：名字 · 条数，箭头跟着 aria-expanded', () => {
  it('收起的折叠行写名字和条数，读成「已结束 · 2 件」', () => {
    const html = renderToStaticMarkup(
      createElement(FoldToggle, {
        open: false,
        onToggle: () => undefined,
        label: '已结束',
        count: 2,
        unit: '件',
      }),
    );
    expect(html).toContain('class="fold-head"');
    expect(html).toContain('aria-expanded="false"');
    expect(html.replace(/<[^>]+>/g, '')).toBe('已结束 · 2 件');
  });

  it('没给条数就只写名字；展开时 aria-expanded 为 true', () => {
    const html = renderToStaticMarkup(
      createElement(FoldToggle, { open: true, onToggle: () => undefined, label: '收起' }),
    );
    expect(html).toContain('aria-expanded="true"');
    expect(html).not.toContain('fold-count');
  });

  it('summary 里用的 FoldLabel 默认量词是「个」', () => {
    const html = renderToStaticMarkup(createElement(FoldLabel, { label: '开发用', count: 1 }));
    expect(html.replace(/<[^>]+>/g, '')).toBe('开发用 · 1 个');
  });
});

describe('按键帽', () => {
  it('程序写法画成一颗颗键，不露 CommandOrControl', () => {
    const html = renderToStaticMarkup(
      createElement(Keycaps, { shortcut: 'CommandOrControl+Shift+Space', platform: 'other' }),
    );
    expect(html.match(/<kbd/g)).toHaveLength(3);
    expect(html).toContain('aria-label="Ctrl 加 Shift 加 Space"');
    expect(html).not.toContain('CommandOrControl');
  });

  it('按钮上只给眼睛看的按键帽不进读屏', () => {
    const html = renderToStaticMarkup(
      createElement(Keycaps, { shortcut: 'Alt+A', platform: 'other', decorative: true }),
    );
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain('aria-label');
  });
});

describe('成员头像', () => {
  it('有官方图标的画图标，风用自己的应用图标', () => {
    for (const memberId of ['claude', 'antigravity', 'marvis', 'feng']) {
      const html = renderToStaticMarkup(
        createElement(MemberAvatar, { memberId, label: memberId, color: 'var(--c-member-1)' }),
      );
      expect(html).toContain('<img');
      expect(html).toContain('member-icon');
    }
  });

  it('没有官方图标的（Codex）画字印，底色用成员色，沿用原来的尺寸类名', () => {
    const html = renderToStaticMarkup(
      createElement(MemberAvatar, {
        memberId: 'codex',
        label: 'Codex',
        color: 'var(--c-member-2)',
        className: 'inbox-seal',
      }),
    );
    expect(html).not.toContain('<img');
    expect(html).toContain('class="inbox-seal"');
    expect(html).toContain('background:var(--c-member-2)');
    expect(html).toContain('>Co<');
  });
});
