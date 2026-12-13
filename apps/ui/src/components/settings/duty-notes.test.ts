import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DUTY_CROSS_NOTE, MemberHead } from './DispatchMembers';
import { ENABLED_CROSS_NOTE } from './DispatchRules';

describe('两个接活开关互相标注', () => {
  it('两句说明照定稿规格写', () => {
    expect(DUTY_CROSS_NOTE).toBe('分工规则里的「允许接活」也管派活，关掉一样没人接');
    expect(ENABLED_CROSS_NOTE).toBe('成员卡上的「在岗」也管派活');
  });

  it('成员卡「在岗」开关的读屏说明指到那一句', () => {
    const html = renderToStaticMarkup(
      createElement(MemberHead, {
        member: {
          id: 'codex',
          name: 'Codex',
          seal: 'C',
          role: '',
          tier: '主力层',
          duty: '',
          color: 'var(--c-member-2)',
        },
        onDuty: true,
        installed: true,
        disabled: false,
        dutyAvailable: true,
        saveFailure: '',
        onRemove: undefined,
        onDutyChange: () => undefined,
      }),
    );
    const describedBy = /role="switch"[^>]*aria-describedby="([^"]+)"/.exec(html)?.[1] ?? '';
    expect(describedBy).not.toBe('');
    expect(html).toContain(`id="${describedBy}">${DUTY_CROSS_NOTE}</p>`);
  });
});
