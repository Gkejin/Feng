/**
 * 风改了自己的代码后做新版：先跑检查再打包，做好的新版由更新程序备好、点「重启完成更新」换上。
 * 不单占一行：做新版是更新的前一段，写在「关于与更新」的「更新」那行里（UpdateRows）。
 */
import { useEffect, useState } from 'react';
import { isSelfReleaseView, type SelfReleaseView } from '@feng/contracts';
import { messageOf } from '@host';

/** 同一天只写几点几分，不是同一天再带上日期。 */
function clock(ms: number | null, now = Date.now()): string {
  if (ms === null) return '';
  const at = new Date(ms);
  const time = at.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  return at.toDateString() === new Date(now).toDateString()
    ? time
    : `${at.getMonth() + 1}月${at.getDate()}日 ${time}`;
}

/** 派活状态里最近一次做新版：风改了自己的源码、改动并回去以后，派活排队做的那一版。 */
export function useSelfRelease(): SelfReleaseView | null {
  const [view, setView] = useState<SelfReleaseView | null>(null);
  useEffect(() => {
    let active = true;
    const off = window.fengApp.onDispatchState((state) => {
      if (!active) return;
      const value = state.selfRelease;
      setView(isSelfReleaseView(value) ? value : null);
    });
    void window.fengApp.dispatchCommand({ op: 'state' }).catch(() => undefined);
    return () => {
      active = false;
      off();
    };
  }, []);
  return view;
}

/**
 * 做新版这一段在「更新」那行写的话：在做、做好了、没做成各一句。
 * 做好了以后更新程序接手；没填更新来源时装不上，要说清去哪填。
 */
export function selfReleaseText(view: SelfReleaseView, now = Date.now(), canUpdate = true): string {
  if (view.status === 'running') {
    const again = view.queued ? '；做完还会再做一次，把刚才的新改动也带上' : '';
    return `风改进了自己，正在做成新版：先跑一遍检查再打包，${clock(view.startedAt, now)} 开始，一般十几分钟${again}`;
  }
  if (view.status === 'done') {
    return canUpdate
      ? `风做好了新版 ${view.version}（${clock(view.finishedAt, now)}），正在备好…`
      : `风做好了新版 ${view.version}，但还没填更新来源，装不上：先到下面「更新来源」填好，再点「检查更新」`;
  }
  // 下一步跟着按钮说：有日志才叫人去看日志
  const next =
    view.logFile === '' ? '点「再做一次」重新做' : '点「看日志」看原因，或点「再做一次」';
  return `风改进了自己，但没能做成新版：卡在「${view.failedStep}」（${clock(view.finishedAt, now)}）。${next}`;
}

/** 没做成时那两个按钮背后的事：看日志、再做一次；没办成的原因交给「更新」那行写出来。 */
export function useSelfReleaseActions(view: SelfReleaseView | null): {
  readonly problem: string;
  readonly retrying: boolean;
  readonly retry: () => void;
  readonly openLog: () => void;
} {
  const [problem, setProblem] = useState('');
  const [retrying, setRetrying] = useState(false);
  const retry = (): void => {
    setProblem('');
    setRetrying(true);
    void window.fengApp
      .dispatchCommand({ op: 'selfRelease' })
      .catch((error: unknown) => {
        setProblem(`没能重新开始做新版：${messageOf(error)}。过一会儿再点「再做一次」`);
      })
      .finally(() => setRetrying(false));
  };
  const openLog = (): void => {
    if (view === null || view.logFile === '') return;
    setProblem('');
    window.fengApp
      .previewOpenExternal({ path: view.logFile })
      .catch((error: unknown) =>
        setProblem(`没能打开日志：${messageOf(error)}。再点一次「看日志」试试`),
      );
  };
  return { problem, retrying, retry, openLog };
}
