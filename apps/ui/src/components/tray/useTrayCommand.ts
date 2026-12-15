import { useEffect } from 'react';

/** 托盘「新对话」要跑的命令：和命令面板、Ctrl+N 同一条。 */
export const NEW_CHAT_COMMAND = 'groups.newSession';
/** 界面刚加载时群聊插件可能还没登记命令：隔一会儿再试，最多等这么久。 */
export const TRAY_RETRY_MS = 500;
export const TRAY_RETRY_TIMES = 40;

/**
 * 托盘留的事交给界面做：现在只有「新对话」。命令还没登记（插件还在加载）就隔一会儿再试，
 * 试满还不行就算了，主窗口已经调出来了。返回取消函数，界面卸载时停掉还在等的重试。
 */
export function runTrayCommand(
  runCommand: (id: string) => boolean,
  schedule: (callback: () => void, ms: number) => () => void,
  times = TRAY_RETRY_TIMES,
): () => void {
  let cancel: () => void = () => undefined;
  let stopped = false;
  const attempt = (left: number): void => {
    if (stopped) return;
    if (runCommand(NEW_CHAT_COMMAND) || left <= 1) return;
    cancel = schedule(() => attempt(left - 1), TRAY_RETRY_MS);
  };
  attempt(times);
  return () => {
    stopped = true;
    cancel();
  };
}

/**
 * 听托盘的通知、并在加载好时主动取一次（点托盘时界面可能还没加载，推送会丢），取到就照做。
 * 旧外壳没有这两条就什么都不做。
 */
export function useTrayCommand(runCommand: (id: string) => boolean): void {
  useEffect(() => {
    const app = window.fengApp;
    let active = true;
    const cancels: (() => void)[] = [];
    const schedule = (callback: () => void, ms: number): (() => void) => {
      const timer = setTimeout(callback, ms);
      return () => clearTimeout(timer);
    };
    const take = (): void => {
      void app
        .takeTrayCommand?.()
        .then((command) => {
          if (active && command === 'newChat') cancels.push(runTrayCommand(runCommand, schedule));
        })
        .catch(() => undefined);
    };
    take();
    const off = app.onTrayCommand?.(take) ?? (() => undefined);
    return () => {
      active = false;
      off();
      for (const cancel of cancels) cancel();
    };
  }, [runCommand]);
}
