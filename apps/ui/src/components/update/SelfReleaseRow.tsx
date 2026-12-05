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

/** 派活状态里最近一次出新版：风改了自己的源码、改动并回去以后，派活排队出的那一版。 */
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

/** 出新版的话：在出、出好了、没出成各一句。 */
export function selfReleaseText(view: SelfReleaseView, now = Date.now()): string {
  if (view.status === 'running') {
    const again = view.queued ? '；出完还会再出一次，带上刚并进来的改动' : '';
    return `正在出新版：跑整轮检查再打包，${clock(view.startedAt, now)} 开始，一般要十几分钟${again}`;
  }
  if (view.status === 'done') {
    return `新版 ${view.version} 出好了（${clock(view.finishedAt, now)}），更新程序备好后点「重启完成更新」换上`;
  }
  return `没能出新版：${view.failedStep}（${clock(view.finishedAt, now)}）`;
}

/**
 * 「关于与更新」里出新版那一行：只在风改过自己的源码以后出现。
 * 没出成的能看记录、能再出一次；出好了的交给上面「更新」那行备好、换上。
 */
export function SelfReleaseRow({ view }: { readonly view: SelfReleaseView }) {
  const [problem, setProblem] = useState('');
  const [retrying, setRetrying] = useState(false);
  const retry = (): void => {
    setProblem('');
    setRetrying(true);
    void window.fengApp
      .dispatchCommand({ op: 'selfRelease' })
      .catch((error: unknown) => {
        setProblem(`没能开始出新版：${messageOf(error)}。稍后再点一次「再出一次」`);
      })
      .finally(() => setRetrying(false));
  };
  return (
    <div
      className="settings-about-row"
      data-testid="settings-self-release"
      data-state={view.status}
    >
      <dt>出新版</dt>
      <dd className="settings-update">
        <span className="settings-update-line">
          <span
            className="settings-update-text"
            data-tone={view.status === 'failed' ? 'error' : undefined}
            role="status"
          >
            {selfReleaseText(view)}
          </span>
          {view.status === 'failed' ? (
            <>
              <button
                type="button"
                className="link-btn"
                data-testid="settings-self-release-log"
                disabled={view.logFile === ''}
                onClick={() => {
                  setProblem('');
                  window.fengApp
                    .previewOpenExternal({ path: view.logFile })
                    .catch((error: unknown) => setProblem(`没能打开记录：${messageOf(error)}`));
                }}
              >
                看记录
              </button>
              <button
                type="button"
                className="link-btn"
                data-testid="settings-self-release-retry"
                disabled={retrying}
                onClick={retry}
              >
                再出一次
              </button>
            </>
          ) : null}
        </span>
        {problem === '' ? null : (
          <span className="settings-update-text" data-tone="error" role="alert">
            {problem}
          </span>
        )}
      </dd>
    </div>
  );
}
