import type { SettingsView } from '@feng/contracts';
import './reading.css';

/** 阅读模式只保留根字号倍率一条放大路径；其余令牌按调研卡 4.1 落值。 */
function apply(view: SettingsView): void {
  const root = document.documentElement;
  const font = view.values['reading.fontSize'];
  const scale = typeof font === 'number' && font > 0 ? font / 100 : 1;
  const lineHeight = view.values['reading.lineHeight'];
  const maxWidth = view.values['reading.maxWidth'];
  const focus = view.values['reading.lineFocus'];

  const beforeHeight = root.scrollHeight;
  const beforeTop = root.scrollTop;
  root.style.setProperty('--reading-scale', String(scale));
  root.style.setProperty(
    '--reading-leading',
    String(typeof lineHeight === 'number' && lineHeight > 0 ? lineHeight / 100 : 1.7),
  );
  root.style.setProperty(
    '--reading-measure',
    typeof maxWidth === 'number' && maxWidth > 0 ? maxWidth / 15 + 'em' : '32em',
  );
  root.style.setProperty(
    '--reading-focus',
    typeof focus === 'string' && focus !== 'off' ? focus : '0',
  );
  root.dataset['scale'] = scale > 1.25 ? 'large' : 'normal';
  updateFocus();
  // 字号换了以后内容高度会变，按比例把阅读位置带回去；overflow-anchor 由 CSS 关掉。
  window.requestAnimationFrame(() => {
    if (beforeHeight > 0 && root.scrollHeight > 0) {
      root.scrollTop = (beforeTop / beforeHeight) * root.scrollHeight;
    }
  });
}

let initialized = false;

/** 由 UI 入口调用；模块导入时只加载代码，不摸浏览器宿主。 */
export function init(): void {
  if (initialized) return;
  initialized = true;
  void window.fengApp
    .getSettings()
    .then(apply)
    .catch(() => {
      // 基座还没连上时先不落值，等 onSettingsChange 推第一份视图。
    });
  window.fengApp.onSettingsChange(apply);
  window.addEventListener('scroll', onScroll, true);
}

/** 行聚焦按视口中线找当前消息块，只压暗上下窗口之外的正文；不抢滚动。 */
function updateFocus(): void {
  const focus = document.documentElement.style.getPropertyValue('--reading-focus');
  const entries = Array.from(document.querySelectorAll<HTMLElement>('.entry'));
  const center = window.innerHeight / 2;
  let nearest = 0;
  let best = Number.POSITIVE_INFINITY;
  entries.forEach((entry, index) => {
    const rect = entry.getBoundingClientRect();
    const distance = Math.abs(rect.top + rect.height / 2 - center);
    if (distance < best) {
      best = distance;
      nearest = index;
    }
  });
  const radius = focus === '0' ? -1 : (Number(focus) - 1) / 2;
  entries.forEach((entry, index) => {
    entry.classList.toggle('is-dim', radius >= 0 && Math.abs(index - nearest) > Math.floor(radius));
  });
}

let scheduled = false;
function onScroll(): void {
  if (scheduled) return;
  scheduled = true;
  window.requestAnimationFrame(() => {
    scheduled = false;
    updateFocus();
  });
}
