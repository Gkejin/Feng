import { useEffect, useState } from 'react';

type LoginItemState =
  | { readonly available: false; readonly reason: string }
  | { readonly available: true; readonly openAtLogin: boolean };

/**
 * 关于与更新里的「开机启动」一行：打开前当场说清会发生什么，再点一次才真的写进系统；关掉不用确认。
 * 状态每次都从系统读回，界面不自己记。
 */
export function LoginItemRow() {
  const [state, setState] = useState<LoginItemState | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    window.fengApp
      .loginItemCommand({ op: 'state' })
      .then((next) => {
        if (alive) setState(next);
      })
      .catch(() => {
        if (alive) {
          setState({ available: false, reason: '没能读到开机启动的状态，关掉设置再打开试试' });
        }
      });
    return () => {
      alive = false;
    };
  }, []);

  const apply = (openAtLogin: boolean): void => {
    setError('');
    void window.fengApp
      .loginItemCommand({ op: 'set', openAtLogin })
      .then(setState)
      .catch(() =>
        setError(openAtLogin ? '没能打开开机启动，再试一次' : '没能关掉开机启动，再试一次'),
      )
      .finally(() => setConfirming(false));
  };

  return (
    <div className="settings-about-row" data-testid="settings-login-item">
      <dt>开机启动</dt>
      <dd>
        {state === null ? (
          <span className="settings-login-note">读取中…</span>
        ) : !state.available ? (
          <span className="settings-login-note">{state.reason}</span>
        ) : confirming ? (
          <span className="settings-login-confirm" role="group" aria-label="确认开机启动">
            <span>
              登录 Windows
              后自动打开风，只进托盘、不弹窗口；系统的「启动应用」里会多一项，在那里也能关。
            </span>
            <button
              type="button"
              className="btn btn-primary"
              data-testid="settings-login-item-confirm"
              onClick={() => apply(true)}
            >
              打开开机启动
            </button>
            <button type="button" className="btn" onClick={() => setConfirming(false)}>
              先不开
            </button>
          </span>
        ) : (
          <button
            type="button"
            role="switch"
            aria-checked={state.openAtLogin}
            aria-label="开机启动"
            data-testid="settings-login-item-switch"
            className={'settings-switch' + (state.openAtLogin ? ' is-on' : '')}
            onClick={() => {
              if (state.openAtLogin) apply(false);
              else setConfirming(true);
            }}
          >
            <span className="settings-switch-thumb" />
          </button>
        )}
        {error === '' ? null : (
          <span className="settings-field-error" role="alert">
            {error}
          </span>
        )}
      </dd>
    </div>
  );
}
