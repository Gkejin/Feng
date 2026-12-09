import { useEffect, useState } from 'react';
import { currentKeyPlatform, shortcutLabel } from './shortcut-label';

const COMPOSER_SELECTOR = '.aui-composer-input';

/** 外壳刚把窗口拉到前台，输入框可能还没挂上：等两帧再聚焦。 */
function focusComposer(): void {
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      const input = document.querySelector<HTMLTextAreaElement>(COMPOSER_SELECTOR);
      input?.focus();
    });
  });
}

/**
 * 随手问快捷键：按下时聚焦对话输入框；注册失败（被别的软件占了）时给出提示文字。
 * 界面晚于外壳注册加载，所以先主动取一次结果，再听后续推送。
 */
export function useQuickAskShortcut(): { notice: string; dismiss: () => void } {
  const [blocked, setBlocked] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    const app = window.fengApp;
    let active = true;
    const take = (status: { accelerator: string; ok: boolean } | null): void => {
      if (!active || status === null) return;
      setBlocked(status.ok ? null : status.accelerator);
    };
    void app
      .getShortcutStatus()
      .then(take)
      .catch(() => undefined);
    const offStatus = app.onShortcutStatus(take);
    const offFocus = app.onFocusComposer(focusComposer);
    return () => {
      active = false;
      offStatus();
      offFocus();
    };
  }, []);

  const notice =
    blocked !== null && !dismissed
      ? `快捷键 ${shortcutLabel(blocked, currentKeyPlatform())} 被别的软件占用了，暂时不能用它唤出风`
      : '';
  return { notice, dismiss: () => setDismissed(true) };
}
