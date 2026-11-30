/* global window, document, URLSearchParams, ResizeObserver */
'use strict';
/**
 * 面板脚本：前半段是和风的握手（说准备好了、收主题颜色、报自己多高），照抄就行；
 * 最后那段「面板自己的事」换成你要的逻辑。面板跑在沙箱里，拿不到网络和本地存储。
 */
(() => {
  const nonce = new URLSearchParams(window.location.search).get('pa') ?? '';
  window.parent.postMessage({ id: 'ui.ready', nonce, method: 'ui.ready', params: {} }, '*');
  window.addEventListener('message', (event) => {
    const data = event.data;
    // 只认风的窗口发来的：来源是 app://local、而且是外面那一层。
    if (
      event.origin !== 'app://local' ||
      event.source !== window.parent ||
      data === null ||
      typeof data !== 'object'
    ) {
      return;
    }
    if (data.type === 'ui.theme' && typeof data.style === 'string') {
      let element = document.getElementById('pa-tokens');
      if (element === null) {
        element = document.createElement('style');
        element.id = 'pa-tokens';
        document.head.appendChild(element);
      }
      element.textContent = data.style.replace(/^<style[^>]*>/, '').replace(/<\/style>$/, '');
      if (typeof data.theme === 'string') document.documentElement.dataset.theme = data.theme;
      if (typeof data.packageId === 'string') {
        document.documentElement.dataset.themePackage = data.packageId;
      }
    }
  });
  new ResizeObserver((entries) => {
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
  }).observe(document.body);

  // 面板自己的事：每秒写一次现在的时间。
  const now = document.getElementById('now');
  const tick = () => {
    if (now !== null) now.textContent = `现在是 ${new Date().toLocaleTimeString('zh-CN')}`;
  };
  tick();
  window.setInterval(tick, 1000);
})();
