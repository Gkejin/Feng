/** S15 命令失败态：顶部横幅只给人话和可执行的下一步，技术细节不进主句。 */
import { explainError } from '@feng/contracts';
import { CHAT_COMPOSER, useService } from '../../host';
import { specificFailureMessage, type CommandFailureView } from './command-failure';
import { ErrorNextSteps } from './ErrorNextSteps';

export type { CommandFailureView };

const SAFE_CODES = new Set([
  'PLUGIN_NOT_FOUND',
  'COMMAND_FAILED',
  'UNLOAD_BLOCKED',
  'BASE_DISCONNECTED',
  'BASE_NOT_READY',
  'COMMAND_TIMEOUT',
]);

/** 交给管家的摘要：哪个插件、做什么没成、分到哪一类、脱敏后的原始信息。 */
export function butlerSummary(failure: CommandFailureView, title: string): string {
  const verb = failure.action === 'plugin:load' ? '加载' : '卸载';
  const detail = failure.message === '' ? '' : `；原始信息（已打码）：${failure.message}`;
  return `插件「${failure.pluginId}」${verb}没成，错误码 ${failure.code}，看着像「${title}」${detail}。帮我看看怎么回事、下一步怎么做。`;
}

export function CommandFailureBanner({
  failure,
  onRetry,
  onOpenSettings,
  onDismiss,
}: {
  readonly failure: CommandFailureView;
  readonly onRetry: (failure: CommandFailureView) => void;
  readonly onOpenSettings?: () => void;
  readonly onDismiss?: () => void;
}) {
  const composer = useService(CHAT_COMPOSER);
  const guidance = explainError({
    code: failure.code,
    message: failure.message,
    cause: failure.cause,
  });
  // 登记过的码照旧用专门文案；笼统码用按原始信息分出来的标题。
  const message = specificFailureMessage(failure.code) ?? guidance.title;
  return (
    <div className="app-notice is-danger app-command-banner" role="alert">
      <span className="app-notice-text">
        <strong>{message}</strong>
      </span>
      {SAFE_CODES.has(failure.code) ? (
        <code className="state-code app-notice-detail">{failure.code}</code>
      ) : null}
      <ErrorNextSteps
        guidance={guidance}
        labels={failure.code === 'PLUGIN_NOT_FOUND' ? { retry: '重试' } : {}}
        handlers={{
          onRetry: () => onRetry(failure),
          ...(onOpenSettings === undefined ? {} : { onOpenSettings }),
          // 换模型直接落到设置页的「模型服务」一节。
          onSwitchModel: () =>
            window.dispatchEvent(
              new CustomEvent('feng-open-setting', { detail: { targetId: 'models.services' } }),
            ),
          ...(composer === undefined
            ? {}
            : { onAskButler: () => composer.askButler(butlerSummary(failure, guidance.title)) }),
          ...(onDismiss === undefined ? {} : { onDismiss }),
        }}
      />
    </div>
  );
}
