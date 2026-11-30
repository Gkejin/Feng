import type { HealthUiState } from '../../host/contracts/health';
import { Popover } from '../preview/overlay';

import { HealthCard } from './HealthCard';
import { headMeta } from './store';
import { useHealthCard } from './useHealth';

function triggerOf(state: HealthUiState): { text: string; tone: string } {
  if (state.phase === 'failed') {
    return { text: '体检没跑成：' + (state.error === '' ? '原因不明' : state.error), tone: 'bad' };
  }
  if (state.phase === 'checking') return { text: headMeta(state), tone: 'checking' };
  if (state.phase === 'idle' || state.report === null) return { text: '体检', tone: 'ok' };
  const problems = state.report.rows.filter((row) => row.status === '有问题').length;
  return problems > 0
    ? { text: '体检：' + String(problems) + ' 项要处理', tone: 'warn' }
    : { text: '体检正常', tone: 'ok' };
}

export function HealthStatus() {
  const { state, recheck, askButler } = useHealthCard();
  const trigger = triggerOf(state);
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          className={'link-btn health-trigger health-trigger--' + trigger.tone}
          data-kind="health-trigger"
          aria-label="体检"
        >
          {trigger.text}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="popover health-popover"
          data-kind="health-popover"
          sideOffset={6}
          align="end"
        >
          <HealthCard state={state} onRecheck={recheck} onAskButler={askButler} />
          <Popover.Arrow className="popover-arrow" />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
