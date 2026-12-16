import { useId, useState } from 'react';
import { messageOf, useHost } from '@host';
import { withNextStep } from './center-actions';

/**
 * 头部的「全部暂停」开关：停新派、在跑的也停。和底栏那个是同一个开关，状态取自工作区，按下走派活命令，两处一起变。
 * 任务中心不自动派（2026-12-14 起），原来并排的「自动派给成员」开关已去掉：排队的活由主助手点名派或你点「派出」。
 */
export function CenterSwitches({
  allPaused,
  onFail,
}: {
  readonly allPaused: boolean;
  readonly onFail: (text: string) => void;
}) {
  const host = useHost();
  const ids = useId();
  const [busy, setBusy] = useState(false);

  function run(send: () => Promise<unknown>, failText: string): void {
    setBusy(true);
    onFail('');
    send()
      .catch((error: unknown) => onFail(withNextStep(failText, messageOf(error), '再点一次试试')))
      .finally(() => setBusy(false));
  }

  return (
    <div className="tc-switches">
      <div className="tc-switch">
        {/* 一个开关说清楚（走查第 41 条）：不再写「全部暂停：开/关」再配一个按钮。 */}
        <span className="tc-switch-state" id={`${ids}-all`}>
          全部暂停
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={allPaused}
          aria-labelledby={`${ids}-all`}
          aria-describedby={`${ids}-hint`}
          aria-busy={busy}
          className={'settings-switch' + (allPaused ? ' is-on' : '')}
          disabled={busy}
          onClick={() =>
            run(
              () => host.dispatch.command(allPaused ? 'resume' : 'pause', {}),
              allPaused ? '没能全部继续' : '没能全部暂停',
            )
          }
        >
          <span className="settings-switch-thumb" />
        </button>
        <span className="tc-switch-hint" id={`${ids}-hint`}>
          {allPaused ? '成员都停着，排队的不动' : '停新派，在跑的也停'}
        </span>
      </div>
    </div>
  );
}
