import { ACTIVITY_JUMP, startActivity, useHost, type ActivityItem } from '@host';
import { useEffect, useRef } from 'react';
import { jumpToSession, useWorkspace } from './session';

let subscribed = false;

/** 顶栏那句里关于成员的一段：几个在回话，或者都空着；后面接 S25 的收件箱和用量。 */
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

  return <span>{live > 0 ? live + ' 个成员在回话' : '成员都空着'}</span>;
}
