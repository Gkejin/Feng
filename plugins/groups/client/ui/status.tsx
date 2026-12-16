import { ACTIVITY_JUMP, setViewingSession, startActivity, useHost, type ActivityItem } from '@host';
import { useEffect, useRef } from 'react';
import { jumpToSession, useWorkspace } from './session';

let subscribed = false;

/** 顶栏那句里关于成员的一段：几个在回话，或者都空着；后面接 S25 的通知和用量。 */
export function LiveStatus() {
  const host = useHost();
  const live = useWorkspace((data) =>
    Object.values(data.running).reduce((sum, members) => sum + members.length, 0),
  );
  const seen = useRef(false);

  useEffect(() => {
    if (subscribed || seen.current) return;
    seen.current = true;
    subscribed = true;
    const stop = startActivity(host);
    const jump = (item: ActivityItem): void => {
      host.navigation.request('message', { sessionId: item.sessionId, itemId: item.id });
    };
    const stopJump = host.services.provide(ACTIVITY_JUMP, jump);
    const stopNav = host.navigation.handle('message', ({ sessionId, itemId }) => {
      void jumpToSession(sessionId).then((opened) => {
        if (opened) host.focus.request('message:' + sessionId + ':' + itemId);
      });
    });
    return () => {
      stop();
      stopJump();
      stopNav();
      subscribed = false;
      seen.current = false;
    };
  }, [host]);

  // 通知里「看过的自动清」：正打开的对话告诉通知那边，它的新回复和进展就算看过了。
  const viewing = useWorkspace((data) => data.activeSessionId);
  useEffect(() => {
    setViewingSession(viewing);
    return () => setViewingSession('');
  }, [viewing]);

  // 都空着时不说：成员旁边已经写着各自有没有空。
  return live > 0 ? <span>{live} 个成员在回话</span> : null;
}
