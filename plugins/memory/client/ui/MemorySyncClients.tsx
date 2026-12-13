import type { MemoryClientStatus, MemorySyncResult } from '@feng/contracts';
import { messageOf } from '@host';

const HAN = /[一-鿿]/u;
const PATHS = /'[^']*'|"[^"]*"|[A-Za-z]:\\\S*/gu;

/**
 * 原因换成人话：去掉引号里的和盘符开头的路径后还有中文的照写；「托管段没删掉：英文报错」这种只换冒号
 * 后面那段；英文报错先认常见的，认不出就写「出了没认出来的错」，不往界面上贴原文。
 */
function plainReason(raw: unknown, empty = '原因不明'): string {
  const text = messageOf(raw)
    .trim()
    .replace(/[。.！!？?；;，,]+$/u, '');
  if (text === '') return empty;
  const cut = text.indexOf('：');
  if (cut > 0 && HAN.test(text.slice(0, cut).replace(PATHS, ''))) {
    // 冒号前的人话留着，只换后面那段；「（原因：…）」收尾的右括号也留着。
    const tail = text.slice(cut + 1);
    const close = /[）)」]*$/u.exec(tail)?.[0] ?? '';
    return text.slice(0, cut + 1) + plainReason(tail.slice(0, tail.length - close.length)) + close;
  }
  const bare = text.replace(PATHS, '').trim();
  if (HAN.test(bare)) return text;
  const plain = messageOf(bare);
  return HAN.test(plain) ? plain : '出了没认出来的错';
}

/** 记忆插件回的原因可能是几段用「；」连起来的：逐段换成人话，重复的只留一段；空的写 empty。 */
export function syncReasonText(raw: string | undefined, empty: string): string {
  const parts = (raw ?? '')
    .split('；')
    .filter((part) => part.trim() !== '')
    .map((part) => plainReason(part));
  return parts.length === 0 ? empty : [...new Set(parts)].join('；');
}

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
                  `没能同步给它：${syncReasonText(client.error, '原因不明')}`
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
          没能同步到这台电脑上的 AI 应用：{syncReasonText(sync.error, '没收到原因')}
          {sync.hint === undefined
            ? '。到「记忆管理」页点「同步到其他 AI 应用」，看是哪一步没成'
            : '；' + sync.hint}
        </p>
      ) : null}
      {error === '' ? null : (
        <p className="settings-field-error" role="alert">
          没能读到各 AI 应用的同步状态：{syncReasonText(error, '原因不明')}
          。关掉设置再打开试试，还不行就重启风
        </p>
      )}
    </div>
  );
}
