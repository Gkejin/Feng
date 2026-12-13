import { useState } from 'react';
import { useLookOf, useUi, useWorkspace, useWorkspaceService } from './session';
import { staleAlertText } from './stale-alert';

/**
 * 对话没在跑时给的固定空数组：选择器每次都返回同一个引用。返回新的 [] 时 zustand 当成状态一直在变、一直重画，
 * React 报错 185（更新死循环），时间线页脚画不出来（t1978）。
 */
const NO_RUNNING: readonly string[] = [];

/** 这个对话里正在回话的成员；没在跑时是同一个固定空数组。 */
export function runningIn(running: Readonly<Record<string, readonly string[]>>, sessionId: string) {
  return running[sessionId] ?? NO_RUNNING;
}

/**
 * 群聊停滞窄条：当前对话在回话却几分钟没新进展时，挂在消息流末尾、贴着输入框上方。
 * 「停止」就是输入框那个停止（同一条 cancel），不另造一条停的路；不给「继续等」：什么都不点就是在等。
 */
export function StaleBar() {
  const sessionId = useWorkspace((data) => data.activeSessionId);
  const running = useWorkspace((data) => runningIn(data.running, sessionId));
  const alert = useUi((ui) => ui.staleAlerts[sessionId]);
  const clearStaleAlert = useUi((ui) => ui.clearStaleAlert);
  const service = useWorkspaceService();
  const lookOf = useLookOf();
  const [stopping, setStopping] = useState(false);
  if (sessionId === '' || alert === undefined || running.length === 0) return null;
  const memberId = alert.memberId !== '' ? alert.memberId : (running[0] ?? '');
  const name = memberId === '' ? '' : lookOf(memberId).label;

  async function stop(): Promise<void> {
    setStopping(true);
    try {
      await service.stop(sessionId);
      clearStaleAlert(sessionId);
    } finally {
      setStopping(false);
    }
  }

  return (
    <div className="group-stale" role="status" data-testid="group-stale-alert">
      <span className="group-stale-text">{staleAlertText(alert, name)}</span>
      <button
        type="button"
        className="group-stale-stop"
        aria-busy={stopping}
        disabled={stopping}
        onClick={() => void stop()}
      >
        {stopping ? '正在停止…' : '停止'}
      </button>
    </div>
  );
}
