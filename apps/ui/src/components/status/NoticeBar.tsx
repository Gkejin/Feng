import type { ReactNode } from 'react';
import { FoldLabel } from '../../host/kit/Fold';
import { NoticeFrame } from './NoticeStack';
import { noticePieces, splitNoticeLines } from './notice-text';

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

// 一行字按段渲染：数字连单位整块不拆行（避免「N 分钟 / N 个 / N 件 / N 条」在末行断开），
// 「」对象名太长时截断、悬停看全名。
function renderPieces(line: string): ReactNode {
  return noticePieces(line).map((piece, index) => {
    const key = `${index}-${piece.value}`;
    if (piece.kind === 'num') {
      return (
        <span key={key} className="app-notice-num">
          {piece.value}
        </span>
      );
    }
    if (piece.kind === 'name') {
      return (
        <span key={key} className="app-notice-name" title={piece.value.slice(1, -1)}>
          {piece.value}
        </span>
      );
    }
    return piece.value;
  });
}

// 文字里有换行时第一行加粗当现象、其余当说明；没有换行照旧一段。
function renderNoticeText(text: string): ReactNode {
  const lines = splitNoticeLines(text);
  if (lines.title === null) return renderPieces(lines.body);
  return (
    <>
      <strong className="app-notice-title">{renderPieces(lines.title)}</strong>
      <span className="app-notice-body">{renderPieces(lines.body)}</span>
    </>
  );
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
      <span
        className={
          'app-notice-text' + (splitNoticeLines(text).title === null ? '' : ' is-two-line')
        }
      >
        {renderNoticeText(text)}
      </span>
      {detail !== undefined && detail !== '' ? (
        <code className="state-code app-notice-detail">{detail}</code>
      ) : null}
      {details !== undefined && details.length > 0 ? (
        <details className="app-notice-details">
          <summary>
            <FoldLabel label="查看详情" count={details.length} unit="条" />
          </summary>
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
