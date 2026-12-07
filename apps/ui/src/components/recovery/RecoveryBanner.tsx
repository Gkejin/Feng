import { useState } from 'react';
import { messageOf } from '@host';
import { CommandFailureBanner, type CommandFailureView } from '../status/CommandFailureBanner';
import { dismissDbRestore, openFileFailureText, type RecoveryView } from './recovery-state';
import './recovery.css';

export function RecoveryBanner({
  view,
  commandFailure,
  onRetry,
  onBackToNormal,
}: {
  readonly view: RecoveryView;
  readonly commandFailure: CommandFailureView | null;
  readonly onRetry: (failure: CommandFailureView) => void;
  readonly onBackToNormal: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [actionError, setActionError] = useState('');
  // 备份恢复只报一件事（用户定的：坏了自动换回，只弹一个确认按钮），不摆详情和别的操作。
  if (view.kind === 'db-restored') {
    return (
      <section
        className="recovery-banner"
        data-testid="recovery-banner"
        data-mode="db-restored"
        role="status"
        aria-label="数据库已从备份恢复"
      >
        <p className="recovery-banner-reason">
          <span>
            <b className="recovery-banner-title" data-testid="recovery-banner-title">
              {view.title}
            </b>
            ，{view.reason}
          </span>
        </p>
        <div className="recovery-banner-actions">
          <button
            type="button"
            className="link-btn"
            data-testid="recovery-dismiss"
            onClick={() => dismissDbRestore(view.restoredAt)}
          >
            知道了
          </button>
        </div>
      </section>
    );
  }
  const failure = view.startupFailure;
  const location =
    failure !== null && failure.file !== '' && failure.line > 0
      ? `${failure.file}（第 ${String(failure.line)} 行）`
      : '';

  const backToNormal = async (): Promise<void> => {
    setSwitching(true);
    setActionError('');
    onBackToNormal();
    try {
      await window.fengApp.switchStartMode('normal');
    } catch (error) {
      setActionError(`没能重启：${messageOf(error)}。再点一次「回到正常启动」试试`);
    } finally {
      setSwitching(false);
    }
  };

  const askButler = (): void => {
    window.dispatchEvent(
      new CustomEvent('feng-butler-review', {
        detail: { reason: view.reason, startupFailure: view.startupFailure },
      }),
    );
  };

  // 按钮在停下页叫「打开出错的文件」、在详情里叫「打开这个文件」：没打开时照点的那个按钮名叫人再点。
  const openFailureFile = (buttonLabel: string): void => {
    if (failure === null || failure.file === '') return;
    setActionError('');
    void window.fengApp.previewOpen({ path: failure.file }).catch((error: unknown) => {
      setActionError(openFileFailureText(buttonLabel, messageOf(error)));
    });
  };

  // 后台连着重启都没起来、停下了：说清停在哪一步、什么错，给一个重新启动。
  // 走「重启后台」：停下以后它重新拉起后台，拉不起来会抛错带原因，原因原样写在横幅里。
  if (view.kind === 'stopped') {
    const relaunch = async (): Promise<void> => {
      setSwitching(true);
      setActionError('');
      try {
        await window.fengApp.restartBase();
      } catch (error) {
        setActionError(
          `没能重新启动：${messageOf(error)}。再点一次「重新启动」试试，还不行就关掉风重新打开`,
        );
      } finally {
        setSwitching(false);
      }
    };
    return (
      <section
        className="recovery-banner"
        data-testid="recovery-banner"
        data-mode="stopped"
        role="alert"
        aria-label="风的后台停了"
      >
        <p className="recovery-banner-reason">
          <span>
            <b className="recovery-banner-title" data-testid="recovery-banner-title">
              {view.title}
            </b>
            ，{view.reason}
          </span>
        </p>
        <div className="recovery-banner-actions">
          {location === '' ? null : (
            <button
              type="button"
              className="link-btn"
              title={location}
              onClick={() => openFailureFile('打开出错的文件')}
            >
              打开出错的文件
            </button>
          )}
          <button
            type="button"
            className="link-btn"
            data-testid="recovery-relaunch"
            disabled={switching}
            onClick={() => void relaunch()}
          >
            {switching ? '正在重新启动…' : '重新启动'}
          </button>
        </div>
        {actionError !== '' && (
          <p className="recovery-banner-error" role="alert">
            {actionError}
          </p>
        )}
      </section>
    );
  }

  return (
    <section
      className="recovery-banner"
      data-testid="recovery-banner"
      data-mode={view.kind}
      role="status"
      aria-label={view.kind === 'safe' ? '安全模式提示' : '退回上次可用配置的提示'}
    >
      {/* 标题和原因是一句话：放进同一段里接着排，不当两个弹性块，逗号前才不会空出一截 */}
      <p className="recovery-banner-reason">
        <span>
          <b className="recovery-banner-title" data-testid="recovery-banner-title">
            {view.title}
          </b>
          {view.kind === 'safe' ? '：' : '，'}
          {view.reason}
        </span>
      </p>
      <div className="recovery-banner-actions">
        {view.kind === 'safe' && (
          <button type="button" className="link-btn" onClick={askButler}>
            问风怎么处理
          </button>
        )}
        <button
          type="button"
          className="link-btn"
          data-testid="recovery-toggle-detail"
          aria-expanded={open}
          aria-controls="recovery-banner-detail"
          onClick={() => setOpen((current) => !current)}
        >
          {open ? '收起' : '看是哪里出了问题'}
        </button>
        <button
          type="button"
          className="link-btn"
          data-testid="recovery-back-to-normal"
          disabled={switching}
          title="风会重启一次，按正常设置把插件都启动起来"
          onClick={() => void backToNormal()}
        >
          {switching ? '正在重启…' : '回到正常启动'}
        </button>
      </div>
      {actionError !== '' && (
        <p className="recovery-banner-error" role="alert">
          {actionError}
        </p>
      )}
      {open && (
        <div
          className="recovery-banner-detail"
          id="recovery-banner-detail"
          data-testid="recovery-banner-detail"
        >
          {view.switchText !== '' && <p>{view.switchText}</p>}
          {failure !== null && <p>卡在哪一步：{failure.stage}</p>}
          {location !== '' && (
            <p>
              出错文件：{location}
              <button
                type="button"
                className="link-btn"
                onClick={() => openFailureFile('打开这个文件')}
              >
                打开这个文件
              </button>
            </p>
          )}
          {view.skipped.length === 0 ? (
            <p>插件都启动了</p>
          ) : (
            <p>
              这次没启动的插件：
              {view.skipped.map((item, index) => (
                <span key={item.id}>
                  {index > 0 ? '、' : ''}
                  <span className="recovery-skip-name">{item.title}</span>
                </span>
              ))}
            </p>
          )}
          {commandFailure !== null && (
            <CommandFailureBanner failure={commandFailure} onRetry={onRetry} />
          )}
        </div>
      )}
    </section>
  );
}
