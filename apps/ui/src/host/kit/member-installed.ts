import { useEffect, useState } from 'react';
import type { DispatchConfigView, MemberHealthReportView } from '@feng/contracts';
import { installedState } from '../../components/settings/member-registry';

/**
 * 这台电脑上确定没装的成员（走查 27）：体检的「装没装」那一项查出来没装才算；
 * 还没体检、体检读不到、查不了的都不算没装，照旧列出来，免得数据没到就把人藏掉。
 * 新建小组的成员勾选、任务中心「空着」、定时任务的「交给谁」这些可选项都按它把没装的拿掉。
 */
export function missingMembersOf(report: MemberHealthReportView | null): ReadonlySet<string> {
  if (report === null) return new Set();
  return new Set(report.rows.filter((row) => installedState(row) === false).map((row) => row.id));
}

/** 可选成员里拿掉没装的；成员编号带后缀的（antigravity-claude）按前缀认。 */
export function withoutMissing<T extends { readonly id: string }>(
  members: readonly T[],
  missing: ReadonlySet<string>,
): readonly T[] {
  if (missing.size === 0) return members;
  return members.filter(
    (member) => !missing.has(member.id) && !missing.has(member.id.split(/[-_:]/u)[0] ?? ''),
  );
}

let current: ReadonlySet<string> = new Set();
const listeners = new Set<(next: ReadonlySet<string>) => void>();
let started = false;

function publish(report: MemberHealthReportView | null | undefined): void {
  // 体检结论没变（还是那几位没装）就不惊动订阅的组件。
  const next = missingMembersOf(report ?? null);
  if (next.size === current.size && [...next].every((id) => current.has(id))) return;
  current = next;
  for (const listener of listeners) listener(current);
}

/** 头一个用的组件挂上时才去读派活配置并跟着它的推送走；读不到就当都装了。 */
function start(): void {
  if (started) return;
  // 插件那份类型里没有 window.fengApp：按需要的两个方法自己写形状。
  const api =
    typeof window === 'undefined'
      ? undefined
      : (
          window as unknown as {
            fengApp?: {
              getDispatchConfig(): Promise<DispatchConfigView>;
              onDispatchConfig(callback: (view: DispatchConfigView) => void): () => void;
            };
          }
        ).fengApp;
  if (api === undefined) return;
  started = true;
  void api
    .getDispatchConfig()
    .then((view) => publish(view.health))
    .catch(() => undefined);
  api.onDispatchConfig((view) => {
    if (view.error === '') publish(view.health);
  });
}

/** 确定没装的成员编号；体检结论一变就跟着变。 */
export function useMissingMembers(): ReadonlySet<string> {
  const [missing, setMissing] = useState(current);
  useEffect(() => {
    start();
    listeners.add(setMissing);
    setMissing(current);
    return () => {
      listeners.delete(setMissing);
    };
  }, []);
  return missing;
}
