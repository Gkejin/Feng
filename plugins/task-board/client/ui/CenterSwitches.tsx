import { useId, useState } from 'react';
import { dayLabel, messageOf, useHost } from '@host';
import { setAutoDispatch, withNextStep } from './center-actions';

/**
 * 头部两个开关并排，各写一句管什么：「自动派给成员」只停新派；「全部暂停」停新派、在跑的也停。
 * 全部暂停和底栏那个是同一个开关，状态取自工作区，按下走派活命令，两处一起变。
 */
export function CenterSwitches({
  autoPaused,
  pausedBy,
  pausedAt,
  allPaused,
  ready,
  now,
  onFail,
}: {
  readonly autoPaused: boolean;
  readonly pausedBy: string;
  readonly pausedAt: number;
  readonly allPaused: boolean;
  readonly ready: boolean;
  readonly now: number;
  readonly onFail: (text: string) => void;
}) {
  const host = useHost();
  const ids = useId();
  const [busy, setBusy] = useState<'' | 'auto' | 'all'>('');
  const who = pausedBy === 'user' ? '你' : pausedBy === 'scheduler' ? '主助手' : '';
  const when = pausedAt > 0 ? dayLabel(pausedAt, now) : '';
  const byWhom = [who, when].filter((part) => part !== '').join(' ');

  function run(kind: 'auto' | 'all', send: () => Promise<unknown>, failText: string): void {
    setBusy(kind);
    onFail('');
    send()
      .catch((error: unknown) => onFail(withNextStep(failText, messageOf(error), '再点一次试试')))
      .finally(() => setBusy(''));
  }

  // 开着时那句说关掉会怎样；关着时先说谁几点关的，再说现在只停了新派（定稿「主助手 07:41 关的 · 只停新派」）。
  const autoHint = autoPaused
    ? [byWhom === '' ? '' : `${byWhom} 关的`, '只停新派'].filter((part) => part !== '').join(' · ')
    : '关掉只停新派，在跑的不停';

  return (
    <div className="tc-switches">
      <div className="tc-switch">
        <span className="tc-switch-state" id={`${ids}-auto`}>
          自动派给成员：{autoPaused ? '关' : '开'}
        </span>
        {/* 按钮字只有「打开」「关掉」，读屏靠描述知道切的是哪个开关。 */}
        <button
          type="button"
          className="tc-action"
          aria-describedby={`${ids}-auto`}
          aria-busy={busy === 'auto'}
          disabled={busy !== '' || !ready}
          onClick={() =>
            run(
              'auto',
              async () => {
                // 后端拒了也要说：回执里 ok 为假时当失败处理，原因照写。
                const result = await setAutoDispatch(host, autoPaused);
                if (!result.ok) throw new Error(result.reason);
              },
              autoPaused ? '没能打开自动派给成员' : '没能关掉自动派给成员',
            )
          }
        >
          {autoPaused ? '打开' : '关掉'}
        </button>
        <span className="tc-switch-hint">{autoHint}</span>
      </div>
      <div className="tc-switch">
        <span className="tc-switch-state" id={`${ids}-all`}>
          全部暂停：{allPaused ? '开' : '关'}
        </span>
        <button
          type="button"
          className="tc-action"
          aria-describedby={`${ids}-all`}
          aria-busy={busy === 'all'}
          disabled={busy !== ''}
          onClick={() =>
            run(
              'all',
              () => host.dispatch.command(allPaused ? 'resume' : 'pause', {}),
              allPaused ? '没能全部继续' : '没能全部暂停',
            )
          }
        >
          {/* 开着时按钮跟底栏、命令面板同叫「全部继续」；关着时前面已写「全部暂停：关」，按钮只写「暂停」。 */}
          {allPaused ? '全部继续' : '暂停'}
        </button>
        <span className="tc-switch-hint">
          {allPaused ? '成员都停着，排队的不动' : '停新派，在跑的也停'}
        </span>
      </div>
    </div>
  );
}
