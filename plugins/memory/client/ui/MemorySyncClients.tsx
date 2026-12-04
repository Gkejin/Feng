import type { MemoryClientStatus, MemorySyncResult } from '@feng/contracts';

/** 路径只写最后一段，完整路径放悬停，免得一串本机路径占满一行。 */
function lastPart(path: string): string {
  return (
    path
      .split(/[\\/]/u)
      .filter((part) => part !== '')
      .at(-1) ?? path
  );
}

export interface MemorySyncClientsProps {
  readonly clients: readonly MemoryClientStatus[];
  readonly sync: MemorySyncResult | null;
  readonly error: string;
}

/** 成员状态页只展示记忆插件回包的同一份客户端检测与同步结果。 */
export function MemorySyncClients({ clients, sync, error }: MemorySyncClientsProps) {
  return (
    <div className="settings-member-tier" data-testid="memory-sync-clients">
      <h3 className="settings-member-tier-title">记忆同步到的 AI 应用</h3>
      <div className="settings-member-list">
        {clients.map((client) => {
          const status = !client.installed
            ? 'missing'
            : (client.error ?? '') === ''
              ? 'installed'
              : 'error';
          const statusText = !client.installed
            ? '未安装'
            : client.error === undefined
              ? client.selected
                ? '已安装 · 已勾选'
                : '已安装 · 未勾选'
              : '同步出错';
          return (
            <div
              className="settings-member-block"
              key={client.id}
              data-memory-client={client.id}
              data-status={status}
            >
              <div className="settings-member-head">
                <div className="settings-member-identity">
                  <span
                    className="seal"
                    style={{ background: 'var(--c-member-6)' }}
                    aria-hidden="true"
                  >
                    {client.label.slice(0, 1)}
                  </span>
                  <h4 className="settings-member-name">{client.label}</h4>
                </div>
                <span className="settings-member-duty-label">{statusText}</span>
              </div>
              <p className="settings-member-description">
                {!client.installed ? (
                  '这台电脑上没装这个 AI 应用，不会同步给它。'
                ) : (client.error ?? '') !== '' ? (
                  `没能同步给它：${client.error ?? ''}`
                ) : client.path === '' ? (
                  '风自带这项功能，不需要同步到其他 AI 应用的文件夹。'
                ) : (
                  <span title={client.path}>同步到它的 {lastPart(client.path)}</span>
                )}
              </p>
              {client.hint === undefined ? null : (
                <p className="settings-field-error settings-member-save-error" role="alert">
                  {client.hint}
                </p>
              )}
            </div>
          );
        })}
      </div>
      {sync?.status === 'error' ? (
        <p className="settings-field-error" role="alert">
          没能同步到这台电脑上的 AI 应用：{sync.error ?? '没收到原因'}
          {sync.hint === undefined ? '' : '；' + sync.hint}
        </p>
      ) : null}
      {error === '' ? null : (
        <p className="settings-field-error" role="alert">
          没能读到各 AI 应用的同步状态：{error}
        </p>
      )}
    </div>
  );
}
