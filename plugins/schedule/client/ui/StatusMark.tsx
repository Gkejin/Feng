/**
 * 状态点：没跑过、在跑、做完了、没做成、跑过（老记录不知结果）。不只靠颜色：每种一个形状的图标，
 * 悬停有整句提示，读屏念同一句；旁边已经写了同样的话时设 decorative，不重复念。
 */
import { Icon } from '@host';
import type { LastRunKind } from './run-history';

type IconName = Parameters<typeof Icon>[0]['name'];

const ICON: Readonly<Record<LastRunKind, IconName>> = {
  never: 'circle',
  running: 'play',
  done: 'circleCheck',
  failed: 'circleX',
  ran: 'circleMinus',
};

export function StatusMark({
  kind,
  label,
  decorative = false,
}: {
  readonly kind: LastRunKind;
  readonly label: string;
  readonly decorative?: boolean;
}) {
  return (
    <span
      className="schedule-status"
      data-kind={kind}
      title={label}
      {...(decorative ? { 'aria-hidden': true } : { role: 'img', 'aria-label': label })}
    >
      <Icon name={ICON[kind]} />
    </span>
  );
}
