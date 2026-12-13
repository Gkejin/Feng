import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';

/**
 * 把风此刻显示的页面原样导出成网页（结构 + 样式），给设计画布当可编辑的底稿：
 * 截图只能看，导出的元素能直接改字、改色、挪位置，改完对得回代码里的部件和样式类名。
 * 插件界面在 iframe 里，逐个取出正文塞回原位；脚本和事件属性去掉，导出的是这一刻的静态样子。
 * 产出三份：<名字>.html（body 里的结构）、<名字>.css（页面和插件页的全部样式规则）、<名字>.json（窗口尺寸和当前主题变量）。
 */
export async function exportPageHtml(page: Page, directory: string, name: string): Promise<void> {
  // 先取每个插件 iframe 的正文和样式，按出现顺序对上主页面里的 iframe。
  const frames: { html: string; css: string }[] = [];
  for (const handle of await page.locator('iframe').elementHandles()) {
    const frame = await handle.contentFrame();
    if (frame === null) {
      frames.push({ html: '', css: '' });
      continue;
    }
    frames.push(
      await frame.evaluate(() => {
        const rules: string[] = [];
        for (const sheet of Array.from(document.styleSheets)) {
          try {
            for (const rule of Array.from(sheet.cssRules)) rules.push(rule.cssText);
          } catch {
            // 跨源样式表读不到规则，跳过
          }
        }
        return { html: document.body.innerHTML, css: rules.join('\n') };
      }),
    );
  }

  // 要滚动才看得全的页面导成长图：把有滚动条的区域临时撑开，量出整页高度再导，导完还原。
  await page.evaluate(() => {
    const opened: [HTMLElement, string][] = [];
    for (const node of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
      const style = getComputedStyle(node);
      if (!/(auto|scroll)/u.test(style.overflowY) || node.scrollHeight <= node.clientHeight + 1)
        continue;
      opened.push([node, node.getAttribute('style') ?? '']);
      node.style.setProperty('overflow', 'visible', 'important');
      node.style.setProperty('height', 'auto', 'important');
      node.style.setProperty('max-height', 'none', 'important');
    }
    for (const node of [document.documentElement, document.body]) {
      opened.push([node, node.getAttribute('style') ?? '']);
      node.style.setProperty('height', 'auto', 'important');
      node.style.setProperty('overflow', 'visible', 'important');
    }
    (window as unknown as { __exportOpened: [HTMLElement, string][] }).__exportOpened = opened;
  });
  const result = await page.evaluate((frameParts) => {
    const rules: string[] = [];
    for (const sheet of Array.from(document.styleSheets)) {
      try {
        for (const rule of Array.from(sheet.cssRules)) rules.push(rule.cssText);
      } catch {
        // 跨源样式表读不到规则，跳过
      }
    }
    // 主题变量挂在 :root 上，画布里没有那个根，取出当前算好的值写到导出根节点上。
    const rootStyle = getComputedStyle(document.documentElement);
    const vars: string[] = [];
    for (const prop of Array.from(rootStyle)) {
      if (prop.startsWith('--')) vars.push(`${prop}: ${rootStyle.getPropertyValue(prop).trim()}`);
    }
    const clone = document.body.cloneNode(true) as HTMLElement;
    Array.from(clone.querySelectorAll('iframe')).forEach((iframe, index) => {
      const box = document.createElement('div');
      box.className = iframe.className;
      box.setAttribute('style', `${iframe.getAttribute('style') ?? ''};overflow:hidden`);
      box.setAttribute('data-plugin-frame', iframe.getAttribute('src') ?? '');
      box.innerHTML = frameParts[index]?.html ?? '';
      iframe.replaceWith(box);
    });
    clone.querySelectorAll('script, noscript').forEach((node) => node.remove());
    clone.querySelectorAll('*').forEach((node) => {
      for (const attr of Array.from(node.attributes)) {
        if (attr.name.startsWith('on')) node.removeAttribute(attr.name);
      }
    });
    // 输入框里此刻的字写回 value 属性，导出才看得到。
    const live = Array.from(document.body.querySelectorAll('input, textarea'));
    Array.from(clone.querySelectorAll('input, textarea')).forEach((node, index) => {
      const source = live[index] as HTMLInputElement | HTMLTextAreaElement | undefined;
      if (source === undefined) return;
      if (node instanceof HTMLTextAreaElement) node.textContent = source.value;
      else node.setAttribute('value', source.value);
    });
    const html = document.documentElement;
    return {
      body: clone.innerHTML,
      rootVars: vars.join('; '),
      theme: html.getAttribute('data-theme') ?? '',
      themePackage: html.getAttribute('data-theme-package') ?? '',
      bodyClass: document.body.className,
      css: rules.join('\n'),
      width: window.innerWidth,
      height: Math.max(window.innerHeight, document.documentElement.scrollHeight),
    };
  }, frames);
  await page.evaluate(() => {
    const holder = window as unknown as { __exportOpened?: [HTMLElement, string][] };
    for (const [node, style] of holder.__exportOpened ?? []) {
      if (style === '') node.removeAttribute('style');
      else node.setAttribute('style', style);
    }
    delete holder.__exportOpened;
  });

  writeFileSync(
    join(directory, `${name}.css`),
    [result.css, ...frames.map((frame) => frame.css)].join('\n'),
  );
  const meta = {
    width: result.width,
    height: result.height,
    theme: result.theme,
    themePackage: result.themePackage,
    bodyClass: result.bodyClass,
    rootVars: result.rootVars,
  };
  writeFileSync(join(directory, `${name}.json`), JSON.stringify(meta, null, 1));
  writeFileSync(join(directory, `${name}.html`), result.body);
}
