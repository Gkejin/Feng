'use strict';
/**
 * 沙箱帧的通信入口。源码用 TypeScript 写，编成同目录 main.js 给浏览器执行；
 * 独立成文件是为了让类型检查和 lint 管到这段原先的内联脚本。
 * 改完源码要重新编译 main.js，HTML 只引 .js（浏览器不认 .ts，CSP 也不放行内联）。
 */
(() => {
  const nonce = new URLSearchParams(window.location.search).get('pa') ?? '';
  // HTML 里这段是空的：只有脚本真跑起来才会出现这行字，e2e 据此验脚本执行。
  const written = document.getElementById('script-written');
  if (written !== null) {
    written.textContent = '脚本写入：示例面板脚本已运行';
  }
  window.parent.postMessage({ id: 'ui.ready', nonce, method: 'ui.ready', params: {} }, '*');
  window.addEventListener('message', (event) => {
    const data = event.data;
    if (
      event.origin !== 'app://local' ||
      event.source !== window.parent ||
      data === null ||
      typeof data !== 'object'
    ) {
      return;
    }
    const payload = data;
    const type = payload['type'];
    if (type === 'ui.theme') {
      const style = payload['style'];
      const theme = payload['theme'];
      if (typeof style !== 'string' || typeof theme !== 'string') return;
      let element = document.getElementById('pa-tokens');
      if (element === null) {
        element = document.createElement('style');
        element.id = 'pa-tokens';
        document.head.appendChild(element);
      }
      element.textContent = style.replace(/^<style[^>]*>/, '').replace(/<\/style>$/, '');
      document.documentElement.dataset['theme'] = theme;
      const packageId = payload['packageId'];
      if (typeof packageId === 'string')
        document.documentElement.dataset['themePackage'] = packageId;
    }
    if (type === 'ui.width') {
      const width = payload['width'];
      if (typeof width !== 'string' && typeof width !== 'number') return;
      document.documentElement.style.setProperty('--pa-container-width', `${width}px`);
    }
  });
  const observer = new ResizeObserver((entries) => {
    const rect = entries[0]?.contentRect;
    if (rect === undefined) return;
    window.parent.postMessage(
      {
        id: 'ui.resize',
        nonce,
        method: 'ui.resize',
        params: { w: Math.round(rect.width), h: Math.round(rect.height) },
      },
      '*',
    );
  });
  observer.observe(document.body);
})();
