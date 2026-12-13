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
      <strong>上传到自己的 Git 仓库（可选）</strong>
      <p>
        填自己的 Git 仓库地址，登录由 Git 自带的凭据工具弹窗完成；地址里别写账号、密码或令牌。
        不填地址时记忆只存在这台电脑上。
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
          aria-invalid={error !== ''}
          aria-describedby={error !== '' ? 'memory-remote-error' : undefined}
        />
      </label>
      {/* 地址被拒、保存或上传没发出去的原因紧跟在地址框下面，读屏也跟着输入框念。 */}
      {error !== '' ? (
        <p
          id="memory-remote-error"
          className="memory-action-error is-error"
          role="alert"
          data-testid="memory-remote-error"
        >
          {error}
        </p>
      ) : null}
      <label className="memory-client">
        <input
          type="checkbox"
          checked={auto}
          onChange={(event) => onAutoChange(event.target.checked)}
          data-testid="memory-remote-auto"
        />
        <span>保存记忆后自动上传</span>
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
          {loading ? '正在上传…' : '立即上传'}
        </button>
      </div>
      {result === null ? null : (
        <div data-testid="memory-remote-status" data-status={result.status}>
          {result.status === 'disabled' ? (
            <p className="memory-hint">没填仓库地址：记忆只存在这台电脑上。</p>
          ) : null}
          {result.status === 'synced' ? (
            <p
              className="memory-hint"
              title={result.commit === undefined ? undefined : `提交 ${result.commit}`}
            >
              已上传到 {result.remote}
            </p>
          ) : null}
          {result.status === 'up-to-date' ? (
            <p className="memory-hint">仓库里已是最新，这次没有新改动要上传。</p>
          ) : null}
          {result.status === 'error' ? (
            <div className="memory-remote-failure is-error" role="alert">
              <p>没能上传：{result.error ?? '没收到原因'}</p>
              {result.hint === undefined ? null : <p>{result.hint}</p>}
            </div>
          ) : null}
          {result.status === 'disabled' ? null : (
            <ol className="memory-remote-steps" data-testid="memory-remote-steps">
              {result.steps.map((step) => (
                <li key={step.id} data-step={step.id} data-status={step.status}>
                  <span className="memory-remote-step-name">{step.label}</span>
                  <span>{step.message === '' ? '没执行到这一步' : step.message}</span>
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
