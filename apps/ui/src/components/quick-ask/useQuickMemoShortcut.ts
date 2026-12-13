import { useEffect, useState } from 'react';
import { currentKeyPlatform, shortcutLabel, type KeyPlatform } from './shortcut-label';

/** 随手记快捷键没占上时顶部那句提示；占上了是空字符串。 */
export function quickMemoShortcutNotice(blocked: string | null, platform: KeyPlatform): string {
  if (blocked === null || blocked === '') return '';
  return `随手记快捷键 ${shortcutLabel(blocked, platform)} 被别的软件占用了，到「设置 → 随手记」换一个`;
}

/**
 * 随手记快捷键：注册失败（被别的软件或随手问占了）时在顶部给提示。
 * 和随手问一样，界面晚于外壳注册加载，先主动取一次结果，再听后续推送；旧外壳没有这两条就不提示。
 */
export function useQuickMemoShortcut(): { notice: string; dismiss: () => void } {
  const [blocked, setBlocked] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    const app = window.fengApp;
    let active = true;
    const take = (status: { accelerator: string; ok: boolean } | null): void => {
      if (!active || status === null) return;
      setBlocked(status.ok ? null : status.accelerator);
      // 换了个键又被占：再提示一次。
      if (!status.ok) setDismissed(false);
    };
    void app
      .getQuickMemoShortcutStatus?.()
      .then(take)
      .catch(() => undefined);
    const off = app.onQuickMemoShortcutStatus?.(take) ?? (() => undefined);
    return () => {
      active = false;
      off();
    };
  }, []);

  const notice = dismissed ? '' : quickMemoShortcutNotice(blocked, currentKeyPlatform());
  return { notice, dismiss: () => setDismissed(true) };
}
