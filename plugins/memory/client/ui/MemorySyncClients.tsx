import type { MemoryClientStatus, MemorySyncResult } from '@feng/contracts';
import { MemberAvatar, messageOf } from '@host';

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

export interface MemorySyncClientsProps {
  readonly clients: readonly MemoryClientStatus[];
  readonly sync: MemorySyncResult | null;
  readonly error: string;
  /** 勾选或取消一个 AI 应用：写设置 memory.syncClients（和记忆页「同步」里那排勾选同一个键）。 */
  readonly onToggle?: (id: MemoryClientStatus['id']) => void;
  /** 正在写设置的那个 AI 应用：写完前勾选框不能再点。 */
  readonly busyId?: string;
  /** 勾选写不上的原因；空串是没出错。 */
  readonly toggleError?: string;
}

/** 勾上以后写到哪：不报程序内部的文件夹名，说是它每次都读的记忆文件，完整位置放悬停（走查 37）。 */
export function syncPlaceText(label: string): string {
  return `勾上后，风的记忆写进 ${label} 每次启动都读的记忆文件`;
}

/**
 * 设置「成员」末尾的「记忆同步到的 AI 应用」（走查 37）：和上面成员卡隔开一段；
 * 每个装了的 AI 应用一个勾选框，勾的是设置 memory.syncClients；没装的说没装、不给勾。
 * 风自己不用同步（自带记忆），不列进来。状态只用一套说法：没装、同步出错、勾上写到哪。
 */
export function MemorySyncClients({
  clients,
  sync,
  error,
  onToggle,
  busyId = '',
  toggleError = '',
}: MemorySyncClientsProps) {
  const shown = clients.filter((client) => client.id !== 'feng');
  return (
    <div className="settings-member-tier memory-sync-tier" data-testid="memory-sync-clients">
      <h3 className="settings-member-tier-title">记忆同步到的 AI 应用</h3>
      <div className="settings-member-list">
        {shown.map((client) => {
          const status = !client.installed
            ? 'missing'
            : (client.error ?? '') === ''
              ? 'installed'
              : 'error';
          const nameId = `memory-sync-client-${client.id}`;
          return (
            <div
              className="settings-member-block"
              key={client.id}
              data-memory-client={client.id}
              data-status={status}
            >
              <div className="settings-member-head">
                <label className="settings-member-identity memory-sync-pick">
                  <input
                    type="checkbox"
                    checked={client.installed && client.selected}
                    disabled={!client.installed || onToggle === undefined || busyId !== ''}
                    aria-labelledby={nameId}
                    onChange={() => onToggle?.(client.id)}
                  />
                  <MemberAvatar
                    memberId={client.id}
                    label={client.label}
                    color="var(--c-member-6)"
                  />
                  <h4 className="settings-member-name" id={nameId}>
                    {client.label}
                  </h4>
                </label>
              </div>
              <p className="settings-member-description">
                {!client.installed ? (
                  `这台电脑上没装 ${client.label}，勾不了`
                ) : (client.error ?? '') !== '' ? (
                  `没能同步给它：${syncReasonText(client.error, '原因不明')}`
                ) : (
                  <span title={client.path}>{syncPlaceText(client.label)}</span>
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
      {toggleError === '' ? null : (
        <p className="settings-field-error" role="alert">
          {toggleError}
        </p>
      )}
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
