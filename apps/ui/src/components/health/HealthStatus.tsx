import type { HealthRowView, HealthUiState } from '../../host/contracts/health';
import { Popover } from '../preview/overlay';

import { HealthCard } from './HealthCard';
import { useHealthCard } from './useHealth';

/** 这一行有问题只是因为没装：可选的成员没装不算要处理，到设置里当「可添加」看。 */
function onlyNotInstalled(row: HealthRowView): boolean {
  const failing = row.checks.filter((item) => item.status === '有问题');
  return (
    row.level !== 'required' &&
    failing.length > 0 &&
    failing.every((item) => item.name === 'installed')
  );
}

/**
 * 顶栏只在要人管时出现（挑刺 2026-12-01 第 8 条：刚装好就报「2 项要处理」，用户以为坏了）：
 * 体检没跑成、或有成员装了却登录失效、出错。没装的可选成员不算；正常、正在查都不占顶栏，到设置页「体检」看。
 */
function triggerOf(state: HealthUiState): { text: string; tone: string } | null {
  if (state.phase === 'failed') {
    return { text: '体检没跑成：' + (state.error === '' ? '原因不明' : state.error), tone: 'bad' };
  }
  if (state.report === null) return null;
  const problems = state.report.rows.filter(
    (row) => row.status === '有问题' && !onlyNotInstalled(row),
  ).length;
  return problems > 0 ? { text: '体检：' + String(problems) + ' 项要处理', tone: 'warn' } : null;
}

/** 设置页里的「体检」一块：平时从这里看各成员能不能干活、重新检测。 */
export function HealthSettingsSection() {
  const { state, recheck, askButler } = useHealthCard();
  return (
    <section className="settings-group" data-group="体检" data-testid="settings-health">
      <h2 className="settings-group-title">体检</h2>
      <HealthCard state={state} onRecheck={recheck} onAskButler={askButler} />
    </section>
  );
}

export function HealthStatus() {
  const { state, recheck, askButler } = useHealthCard();
  const trigger = triggerOf(state);
  if (trigger === null) return null;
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
