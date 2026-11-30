// 插件侧 SDK：只做 postMessage，桥的另一头在宿主；这里没有 DOM 之外的宿主能力。
const HOST_ORIGIN = 'app://local';
// 回宿主也只能用 '*'（父窗口可正常解析）；消息身份靠 nonce，且不携带任何凭据。
const PARENT_TARGET_ORIGIN = '*';
const SLOT_KINDS = ['sidebar.panel', 'settings.section', 'chat.card'];

export function parseSlotKind(kind) {
  return SLOT_KINDS.includes(kind) ? kind : null;
}

function nonceOf(win) {
  try {
    return new URLSearchParams(win.location.search).get('pa') ?? '';
  } catch {
    return '';
  }
}

export function createPanelBridge({ win, onTheme = () => undefined, onWidth = () => undefined }) {
  const onMessage = (event) => {
    if (event.origin !== HOST_ORIGIN || event.source !== win.parent) {
      return;
    }
    const data = event.data;
    if (data === null || typeof data !== 'object') {
      return;
    }
    if (data.type === 'ui.theme') {
      onTheme(data.theme, data.style, data.packageId);
    }
    if (data.type === 'ui.width') {
      onWidth(data.width);
    }
  };
  win.addEventListener('message', onMessage);
  return () => win.removeEventListener('message', onMessage);
}

export function reportResize(parent, w, h, nonce = '') {
  parent.postMessage(
    { id: 'resize', nonce, method: 'ui.resize', params: { w, h } },
    PARENT_TARGET_ORIGIN,
  );
}

export function releaseFocus(parent, nonce = '') {
  parent.postMessage(
    { id: 'focus', nonce, method: 'ui.releaseFocus', params: {} },
    PARENT_TARGET_ORIGIN,
  );
}

export function reportReady(parent, nonce, params) {
  parent.postMessage({ id: 'ready', nonce, method: 'ui.ready', params }, PARENT_TARGET_ORIGIN);
}

export { nonceOf };
