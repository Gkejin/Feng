import { useState } from 'react';
import type { ErrorActionKind, ErrorGuidance } from '@feng/contracts';
import './error-next-steps.css';

/**
 * 报错下面那排「下一步」按钮：顶部横幅和成员执行卡共用这一份。
 * 按错误指引给的顺序出按钮；调用方没接上的种类不出，同一种只出第一个。
 */
export interface ErrorNextStepHandlers {
  readonly onRetry?: () => void;
  readonly onOpenSettings?: () => void;
  readonly onSwitchModel?: () => void;
  /** 把错误摘要填进管家对话；没有管家对话时返回 false，按钮旁边说明怎么办。 */
  readonly onAskButler?: () => boolean;
  readonly onDismiss?: () => void;
}

const HANDLER_OF: Readonly<Record<ErrorActionKind, keyof ErrorNextStepHandlers>> = {
  retry: 'onRetry',
  settings: 'onOpenSettings',
  switchModel: 'onSwitchModel',
  butler: 'onAskButler',
  dismiss: 'onDismiss',
};

/** 没有管家对话时的那句话。 */
export const NO_BUTLER_HINT = '还没有和「风」的对话：先在左栏新建一个和「风」的会话，再点这里';

export function ErrorNextSteps({
  guidance,
  handlers,
  labels = {},
}: {
  readonly guidance: ErrorGuidance;
  readonly handlers: ErrorNextStepHandlers;
  /** 个别场景要换按钮字，比如插件不在清单里时「重试」不说「重新加载」。 */
  readonly labels?: Partial<Record<ErrorActionKind, string>>;
}) {
  const [hint, setHint] = useState('');
  const seen = new Set<ErrorActionKind>();
  const actions = guidance.actions.filter((action) => {
    if (seen.has(action.kind) || handlers[HANDLER_OF[action.kind]] === undefined) return false;
    seen.add(action.kind);
    return true;
  });
  return (
    <>
      {actions.map((action) => (
        <button
          key={action.kind}
          type="button"
          className={'link-btn' + (action.kind === 'dismiss' ? ' app-notice-close' : '')}
          data-action={action.kind}
          onClick={() => {
            if (action.kind === 'butler') {
              setHint(handlers.onAskButler?.() === false ? NO_BUTLER_HINT : '');
              return;
            }
            const handler = handlers[HANDLER_OF[action.kind]] as (() => void) | undefined;
            handler?.();
          }}
        >
          {labels[action.kind] ?? action.label}
        </button>
      ))}
      {hint === '' ? null : (
        <span className="error-next-hint" role="status">
          {hint}
        </span>
      )}
    </>
  );
}
