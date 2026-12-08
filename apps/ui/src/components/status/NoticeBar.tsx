import type { ReactNode } from 'react';
import { NoticeFrame } from './NoticeStack';

/** 窗口内共用提示条：状态、失败、重试和关闭都只在这一处定义；有提示条栈时放进栈里排开。 */
export interface NoticeBarProps {
  readonly text: string;
  readonly tone?: 'neutral' | 'danger' | 'warning';
  readonly role?: 'status' | 'alert';
  readonly detail?: string;
  readonly details?: readonly string[];
  readonly retry?: () => void;
  readonly onClose?: () => void;
  readonly className?: string;
}

// 数字连单位整块不拆行，避免「N 分钟 / N 个 / N 件 / N 条」在末行断开。
function renderNoticeText(text: string): ReactNode {
  const nodes: ReactNode[] = [];
  const pattern = /(\d+(?:\.\d+)?\s*(?:分钟|件事|个|件|条|次|轮|秒))/g;
  let lastIndex = 0;
  let key = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > lastIndex) nodes.push(text.slice(lastIndex, index));
    nodes.push(
      <span key={`${key++}-${match[0]}`} className="app-notice-num">
        {match[0]}
      </span>,
    );
    lastIndex = index + match[0].length;
  }
  if (lastIndex < text.length) nodes.push(text.slice(lastIndex));
  return nodes.length === 0 ? text : nodes;
}

export function NoticeBar({
  text,
  tone = 'neutral',
  role,
  detail,
  details,
  retry,
  onClose,
  className,
}: NoticeBarProps) {
  // 外框管放哪：有栈就进栈排开，没栈或长在弹窗这类比栈高的层里就原地出；这里只管样子，不用钩子。
  return (
    <NoticeFrame
      className={['app-notice', tone === 'neutral' ? '' : 'is-' + tone, className ?? '']
        .filter(Boolean)
        .join(' ')}
      role={role ?? (tone === 'danger' ? 'alert' : 'status')}
    >
      <span className="app-notice-text">{renderNoticeText(text)}</span>
      {detail !== undefined && detail !== '' ? (
        <code className="state-code app-notice-detail">{detail}</code>
      ) : null}
      {details !== undefined && details.length > 0 ? (
        <details className="app-notice-details">
          <summary>查看详情（{details.length}）</summary>
          <ul>
            {details.map((item, index) => (
              <li key={`${index}-${item}`}>{item}</li>
            ))}
          </ul>
        </details>
      ) : null}
      {retry !== undefined ? (
        <button type="button" className="link-btn" onClick={retry}>
          重试
        </button>
      ) : null}
      {onClose !== undefined ? (
        <button type="button" className="link-btn app-notice-close" onClick={onClose}>
          关上
        </button>
      ) : null}
    </NoticeFrame>
  );
}
