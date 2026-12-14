// 覆盖：随手记速记小窗和悬浮按钮的两张页面
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { captureHtml, floatButtonHtml, pageDataUrl, QUICK_MEMO_PAGE_CSP } from './quick-memo-pages';
import {
  QUICK_MEMO_FLOAT_CHANNEL,
  QUICK_MEMO_INVOKE_CHANNEL,
  QUICK_MEMO_OPEN_CHANNEL,
  QUICK_MEMO_SOURCE_CHANNEL,
} from './quick-memo-window';

describe('随手记页面', () => {
  it('两张页面都带内容安全策略，不连网、不引外部字体和脚本', () => {
    for (const html of [captureHtml(), floatButtonHtml()]) {
      expect(html).toContain(QUICK_MEMO_PAGE_CSP);
      expect(html).not.toMatch(/https?:\/\//u);
      expect(html).not.toMatch(/<script[^>]+src=/u);
      expect(html).not.toMatch(/#[0-9a-fA-F]{3,8}\b/u);
    }
    expect(QUICK_MEMO_PAGE_CSP).toContain("default-src 'none'");
  });

  it('速记框：Enter 保存、Shift+Enter 换行、Esc 取消、输入法合成中不保存', () => {
    const html = captureHtml();
    expect(html).toContain("event.key === 'Enter' && !event.shiftKey");
    expect(html).toContain("event.key === 'Escape'");
    expect(html).toContain('event.isComposing');
    expect(html).toContain('api.pasteImage()');
    expect(html).toContain('source-x');
  });

  it('悬浮按钮：点一下呼出，拖动换位置', () => {
    const html = floatButtonHtml();
    expect(html).toContain('api.floatOpen()');
    expect(html).toContain('api.floatDrag(dx, dy)');
    expect(html).toContain('api.floatDragEnd()');
  });

  it('装成 data: 地址', () => {
    expect(pageDataUrl('<p>你好</p>')).toBe(
      `data:text/html;charset=utf-8,${encodeURIComponent('<p>你好</p>')}`,
    );
  });

  it('专属预加载里抄的通道名和外壳这边一致', () => {
    const preload = readFileSync(
      fileURLToPath(new URL('../quick-memo-preload.ts', import.meta.url)),
      'utf8',
    );
    for (const channel of [
      QUICK_MEMO_INVOKE_CHANNEL,
      QUICK_MEMO_FLOAT_CHANNEL,
      QUICK_MEMO_OPEN_CHANNEL,
      QUICK_MEMO_SOURCE_CHANNEL,
    ]) {
      expect(preload).toContain(`'${channel}'`);
    }
    // 预加载只 import electron。
    expect([...preload.matchAll(/from '([^']+)'/gu)].map((match) => match[1])).toEqual([
      'electron',
    ]);
  });
});
