/**
 * 随手记速记小窗和桌面悬浮按钮的两张页面。
 * 页面由外壳直接给（data: 地址），不经基座：基座还在启动、重连时也能立刻呼出来先打字。
 * data: 页面是不透明来源，主窗口那套按来源放行的通道它一个也够不着，只能用专属预加载里那几样。
 * 颜色只用系统配色关键字（Canvas、CanvasText、Highlight……）并跟随系统明暗，不写死色值、不引字体。
 */

/** 两张页面的内容安全策略：只放行页面自带的内联脚本和样式，图片只认 data:（缩略图）。 */
export const QUICK_MEMO_PAGE_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";

/** 页面里用的系统字体：跟随系统界面字体，不额外下载。 */
const FONT = "system-ui, 'Microsoft YaHei UI', sans-serif";

/** 速记小窗：输入框、截图缩略图、来源提示、一行状态。 */
export function captureHtml(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="${QUICK_MEMO_PAGE_CSP}" />
<title>随手记</title>
<style>
  :root { color-scheme: light dark; }
  html, body { margin: 0; height: 100%; background: Canvas; color: CanvasText; font-family: ${FONT}; font-size: 0.875rem; }
  main { box-sizing: border-box; height: 100%; display: flex; flex-direction: column; gap: 0.5rem; padding: 0.75rem; border: 1px solid GrayText; }
  .head { display: flex; align-items: baseline; justify-content: space-between; gap: 0.5rem; -webkit-app-region: drag; user-select: none; }
  .title { font-weight: 600; }
  .hint { color: GrayText; font-size: 0.75rem; margin-left: auto; }
  .pin { -webkit-app-region: no-drag; display: inline-flex; align-items: center; justify-content: center; width: 1.5rem; height: 1.5rem; padding: 0; color: GrayText; background: transparent; border: 1px solid transparent; border-radius: 0.25rem; cursor: pointer; }
  .pin:hover { border-color: GrayText; }
  .pin[aria-pressed="true"] { color: CanvasText; border-color: CanvasText; }
  .pin:focus-visible { outline: 2px solid Highlight; }
  .pin svg { width: 1rem; height: 1rem; pointer-events: none; }
  textarea { flex: 1; min-height: 3.5rem; resize: none; box-sizing: border-box; width: 100%; padding: 0.5rem; font: inherit; line-height: 1.5; color: FieldText; background: Field; border: 1px solid GrayText; border-radius: 0.25rem; }
  textarea:focus { outline: 2px solid Highlight; outline-offset: 0; }
  .row { display: flex; flex-wrap: wrap; align-items: center; gap: 0.375rem; }
  .thumb { position: relative; width: 3rem; height: 3rem; border: 1px solid GrayText; border-radius: 0.25rem; overflow: hidden; }
  .thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .x { font: inherit; line-height: 1; padding: 0 0.25rem; color: CanvasText; background: Canvas; border: 1px solid GrayText; border-radius: 0.25rem; cursor: pointer; }
  .x:focus-visible { outline: 2px solid Highlight; }
  .thumb .x { position: absolute; top: 0; right: 0; }
  .source { color: GrayText; font-size: 0.75rem; max-width: 100%; }
  .source span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 26rem; }
  .status { margin: 0; min-height: 1.125rem; font-size: 0.75rem; color: GrayText; }
  .status.error { color: CanvasText; font-weight: 600; }
  [hidden] { display: none !important; }
</style>
</head>
<body>
<main aria-label="随手记">
  <div class="head"><span class="title">随手记</span><span class="hint">Enter 保存，Shift+Enter 换行，Esc 取消</span><button id="pin" class="pin" type="button" aria-pressed="true" aria-label="窗口置顶" title="窗口置顶：开着时小框压在别的窗口上面"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 4.5l-4 4l-4 1.5l-1.5 1.5l7 7l1.5 -1.5l1.5 -4l4 -4"/><path d="M9 15l-4.5 4.5"/><path d="M14.5 4l5.5 5.5"/></svg></button></div>
  <textarea id="text" placeholder="想到什么，记一笔" aria-label="随手记内容"></textarea>
  <div id="images" class="row" hidden></div>
  <div id="source" class="row source" hidden><span id="source-text"></span><button id="source-x" class="x" type="button" aria-label="不记来源" title="不记来源">×</button></div>
  <p id="status" class="status" role="status"></p>
</main>
<script>
(() => {
  const api = window.fengMemo;
  const text = document.getElementById('text');
  const images = document.getElementById('images');
  const source = document.getElementById('source');
  const sourceText = document.getElementById('source-text');
  const status = document.getElementById('status');
  const pin = document.getElementById('pin');
  let seq = 0;
  const showPinned = (on) => {
    pin.setAttribute('aria-pressed', on ? 'true' : 'false');
    pin.title = on
      ? '窗口置顶：开着时小框压在别的窗口上面，点一下关掉'
      : '窗口置顶：关着时点到别处小框会被盖住，可从任务栏找回，点一下打开';
  };
  pin.addEventListener('click', () => {
    const next = pin.getAttribute('aria-pressed') !== 'true';
    showPinned(next);
    void api.setPinned(next);
    focusInput();
  });
  api.onPinned((message) => { showPinned(message.pinned); });
  let keepSource = true;
  let busy = false;
  const say = (message, error) => {
    status.textContent = message;
    status.className = error ? 'status error' : 'status';
  };
  const reset = () => {
    text.value = '';
    images.replaceChildren();
    images.hidden = true;
    source.hidden = true;
    sourceText.textContent = '';
    keepSource = true;
    busy = false;
    say('', false);
  };
  const focusInput = () => { text.focus(); };
  api.onOpen((open) => {
    if (typeof open.pinned === 'boolean') showPinned(open.pinned);
    if (open.fresh) { reset(); seq = open.seq; }
    focusInput();
  });
  api.onSource((found) => {
    if (found.seq !== seq || !keepSource) return;
    const parts = [found.source.app, found.source.title].filter((part) => part !== '');
    if (parts.length === 0) return;
    sourceText.textContent = '来自 ' + parts.join('：');
    sourceText.title = sourceText.textContent;
    source.hidden = false;
  });
  document.getElementById('source-x').addEventListener('click', () => {
    keepSource = false;
    source.hidden = true;
    focusInput();
  });
  const addThumb = (id, thumb) => {
    const box = document.createElement('div');
    box.className = 'thumb';
    const img = document.createElement('img');
    img.src = thumb;
    img.alt = '粘贴的截图';
    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'x';
    x.textContent = '×';
    x.setAttribute('aria-label', '去掉这张图');
    x.addEventListener('click', () => {
      void api.removeImage(id);
      box.remove();
      images.hidden = images.childElementCount === 0;
      focusInput();
    });
    box.append(img, x);
    images.append(box);
    images.hidden = false;
  };
  text.addEventListener('paste', (event) => {
    const items = event.clipboardData ? Array.from(event.clipboardData.items) : [];
    const hasImage = items.some((item) => item.kind === 'file' && item.type.startsWith('image/'));
    const hasText = items.some((item) => item.kind === 'string' && item.type === 'text/plain');
    // 剪贴板里有文字就照常粘文字（表格、网页常常文字和图一起复制）；只有图时才收图。
    if (!hasImage || hasText) return;
    event.preventDefault();
    void api.pasteImage().then((result) => {
      if (result.ok) { addThumb(result.id, result.thumb); say('', false); }
      else say(result.error, true);
    });
  });
  const save = async () => {
    if (busy) return;
    busy = true;
    say('正在保存', false);
    const result = await api.save({ text: text.value, keepSource });
    busy = false;
    if (!result.ok) say(result.error, true);
  };
  text.addEventListener('keydown', (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') { event.preventDefault(); void api.cancel(); return; }
    if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
      event.preventDefault();
      void save();
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && event.target !== text) { event.preventDefault(); void api.cancel(); }
  });
  void api.ready();
})();
</script>
</body>
</html>
`;
}

/** 桌面边缘的悬浮小按钮：点一下呼出速记框，按住拖动换位置，松手贴回最近的左右边。 */
export function floatButtonHtml(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="${QUICK_MEMO_PAGE_CSP}" />
<title>随手记按钮</title>
<style>
  :root { color-scheme: light dark; }
  html, body { margin: 0; height: 100%; background: transparent; overflow: hidden; }
  button { box-sizing: border-box; width: 100%; height: 100%; padding: 0; display: flex; align-items: center; justify-content: center; color: HighlightText; background: Highlight; border: 1px solid Canvas; border-radius: 50%; opacity: 0.45; cursor: pointer; touch-action: none; }
  button:hover, button:focus-visible { opacity: 0.95; }
  svg { width: 55%; height: 55%; pointer-events: none; }
</style>
</head>
<body>
<button id="button" type="button" aria-label="随手记" title="随手记：点一下记一笔，按住可拖动">
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4l10.5 -10.5a2.8 2.8 0 0 0 -4 -4l-10.5 10.5v4"/><path d="M13.5 6.5l4 4"/></svg>
</button>
<script>
(() => {
  const api = window.fengMemo;
  const button = document.getElementById('button');
  let start = null;
  let dragging = false;
  button.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    button.setPointerCapture(event.pointerId);
    start = { x: event.screenX, y: event.screenY };
    dragging = false;
    api.floatDragStart();
  });
  button.addEventListener('pointermove', (event) => {
    if (start === null) return;
    const dx = event.screenX - start.x;
    const dy = event.screenY - start.y;
    if (!dragging && Math.abs(dx) + Math.abs(dy) < 4) return;
    dragging = true;
    api.floatDrag(dx, dy);
  });
  button.addEventListener('pointerup', () => {
    if (start === null) return;
    start = null;
    if (dragging) api.floatDragEnd();
    else api.floatOpen();
    dragging = false;
  });
  button.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); api.floatOpen(); }
  });
})();
</script>
</body>
</html>
`;
}

/** 页面装成 data: 地址交给 BrowserWindow.loadURL。 */
export function pageDataUrl(html: string): string {
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}
