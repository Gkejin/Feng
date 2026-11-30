import type { MemoryRemoteSyncResult } from './model';

export interface RemoteSyncPanelProps {
  readonly url: string;
  readonly auto: boolean;
  readonly loading: boolean;
  readonly result: MemoryRemoteSyncResult | null;
  readonly error: string;
  readonly onUrlChange: (url: string) => void;
  readonly onAutoChange: (auto: boolean) => void;
  readonly onSave: () => void;
  readonly onPush: () => void;
}

/** 远程 Git 同步：地址与自动推开关存设置；失败时按六步列出哪一步卡住、怎么修。 */
export function RemoteSyncPanel({
  url,
  auto,
  loading,
  result,
  error,
  onUrlChange,
  onAutoChange,
  onSave,
  onPush,
}: RemoteSyncPanelProps) {
  return (
    <section
      className="memory-health memory-remote"
      data-testid="memory-remote"
      aria-busy={loading}
    >
      <strong>远程 Git 同步（可选）</strong>
      <p>
        填自己的 Git 仓库地址，登录交给系统 Git 凭据管理器；地址里不要写用户名、口令或令牌。
        不填地址时只在本机同步。
      </p>
      <label className="memory-field">
        仓库地址
        <input
          className="settings-control"
          type="text"
          spellCheck={false}
          value={url}
          placeholder="https://… 或 git@主机:仓库.git"
          onChange={(event) => onUrlChange(event.target.value)}
          data-testid="memory-remote-url"
        />
      </label>
      <label className="memory-client">
        <input
          type="checkbox"
          checked={auto}
          onChange={(event) => onAutoChange(event.target.checked)}
          data-testid="memory-remote-auto"
        />
        <span>保存记忆后自动推送</span>
      </label>
      <div className="memory-actions">
        <button
          className="ctl"
          type="button"
          onClick={onSave}
          disabled={loading}
          data-testid="memory-remote-save"
        >
          保存远程设置
        </button>
        <button
          className="ctl"
          type="button"
          onClick={onPush}
          disabled={loading}
          data-testid="memory-remote-push"
        >
          {loading ? '上传中…' : '立即上传'}
        </button>
      </div>
      {error !== '' ? (
        <p className="memory-action-error is-error" role="alert" data-testid="memory-remote-error">
          {error}
        </p>
      ) : null}
      {result === null ? null : (
        <div data-testid="memory-remote-status" data-status={result.status}>
          {result.status === 'disabled' ? (
            <p className="memory-hint">没填仓库地址：记忆只在本机同步。</p>
          ) : null}
          {result.status === 'synced' ? (
            <p className="memory-hint">
              已推送到 {result.remote}
              {result.commit === undefined ? '' : `（提交 ${result.commit}）`}
            </p>
          ) : null}
          {result.status === 'up-to-date' ? (
            <p className="memory-hint">远程仓库已是最新，这次没有新提交。</p>
          ) : null}
          {result.status === 'error' ? (
            <div className="memory-remote-failure is-error" role="alert">
              <p>{result.error ?? '远程同步没做成'}</p>
              {result.hint === undefined ? null : <p>{result.hint}</p>}
            </div>
          ) : null}
          {result.status === 'disabled' ? null : (
            <ol className="memory-remote-steps" data-testid="memory-remote-steps">
              {result.steps.map((step) => (
                <li key={step.id} data-step={step.id} data-status={step.status}>
                  <span className="memory-remote-step-name">{step.label}</span>
                  <span>{step.message === '' ? '没走到' : step.message}</span>
                  {step.hint === undefined ? null : (
                    <span className="memory-remote-fix">{step.hint}</span>
                  )}
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </section>
  );
}
