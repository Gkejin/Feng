import { useEffect, useMemo, useState } from 'react';
import {
  APPROVALS,
  dayLabel,
  decidedCards,
  EMPTY_APPROVALS_STORE,
  FoldToggle,
  useHost,
  useService,
  useStore,
  type ApprovalCard,
} from '@host';
import type { CenterData, CenterTaskItem } from './session';
import { PlainRow, TaskRow, type RowKit } from './CenterRows';
import { fetchFinishedPage } from './center-actions';
import { doerOf, FINISHED_PAGE, finishedOrder, isFinishedTask, withLocated } from './center-view';
import { HISTORY_PAGE, historyMeta, historyPage, historyTitle } from './approval-history';

interface Recent {
  readonly tasks: readonly CenterTaskItem[];
  readonly problem: string;
}

/** 组头写的件数：只数列出来的近期那几件，不写历来总数（走查第 45 条：「已结束 2190」只增不减）。 */
export function recentFinishedCount(total: number): number {
  return Math.min(Math.max(0, total), FINISHED_PAGE);
}

/**
 * 已结束：默认收起；展开只列最近结束的 20 件，不翻更早的（走查第 45 条：已结束堆了 2000 多件，
 * 组头数字只增不减，看着像没人清理）。更早的件还在存档里，数据一件不丢：别处叫过来定位的那件照样能露出来。
 * 新后端只发没结束的件、已结束的按页要（这里只要第 1 页）；老后端整份都发，就在本地取最近的。
 * 审批记录自己从审批服务取：先列 20 张，「再看更早的」每次多 20 张；decided 只用来判断整组出不出。
 * 别处叫过来定位的那件已结束的（located）：整组自己展开，那件放在最上面。
 */
export function FinishedSection({
  center,
  decided,
  kit,
  nameOf,
  onOpenCard,
  located = null,
}: {
  readonly center: CenterData;
  readonly decided: readonly ApprovalCard[];
  readonly kit: RowKit;
  readonly nameOf: (memberId: string) => string;
  /** 审批记录点了回到批它的那段对话。 */
  readonly onOpenCard: (card: ApprovalCard) => void;
  /** 按编号取回来、要定位的那件；没有是 null。 */
  readonly located?: CenterTaskItem | null;
}) {
  const host = useHost();
  const [open, setOpen] = useState(false);
  // 换了一件要定位的就把整组展开（渲染时就展开，滚过去时那一行已经在了）。
  const locatedId = located?.id ?? '';
  const [seenLocated, setSeenLocated] = useState('');
  if (locatedId !== seenLocated) {
    setSeenLocated(locatedId);
    if (locatedId !== '') setOpen(true);
  }
  const [recent, setRecent] = useState<Recent | null>(null);
  const paged = center.finishedTotal >= 0;
  const local = useMemo(
    () =>
      paged
        ? []
        : center.tasks
            .filter((task) => !task.container && isFinishedTask(task))
            .sort(finishedOrder)
            .slice(0, FINISHED_PAGE),
    [center.tasks, paged],
  );
  const total = paged ? center.finishedTotal : local.length;
  const approvals = useStore(useService(APPROVALS)?.store ?? EMPTY_APPROVALS_STORE);
  const [historyShown, setHistoryShown] = useState(HISTORY_PAGE);
  // 多取一张只为知道还有没有更早的。
  const history = historyPage(decidedCards(approvals, historyShown + 1), historyShown);

  // 展开着时，或已结束的件数变了（刚做完、刚取消），就取最近的那一页；取回来之前照旧显示上一份，不闪。
  useEffect(() => {
    if (!open || !paged) return undefined;
    let alive = true;
    void fetchFinishedPage(host, 1).then((result) => {
      if (!alive) return;
      setRecent((before) =>
        result.ok
          ? { tasks: result.tasks, problem: '' }
          : { tasks: before?.tasks ?? [], problem: result.reason },
      );
    });
    return () => {
      alive = false;
    };
  }, [open, paged, center.finishedTotal, host]);

  if (total <= 0 && decided.length === 0) return null;

  const tasks = withLocated(paged ? (recent?.tasks ?? []) : local, located);
  // 定稿：已完成、已取消各带标签和时间（「已完成 · 14:20 · Claude」「已取消 · 昨天 18:05」）。
  const metaOf = (task: CenterTaskItem): string => {
    const at = task.finishedAt > 0 ? dayLabel(task.finishedAt, kit.now) : '';
    const parts =
      task.status === 'cancelled' ? ['已取消', at] : ['已完成', at, nameOf(doerOf(task))];
    return parts.filter((part) => part !== '').join(' · ');
  };

  return (
    <section className="tc-section" aria-label="已结束">
      <h3 className="tc-head">
        <FoldToggle
          className="tc-fold"
          open={open}
          onToggle={() => setOpen(!open)}
          label="已结束"
          count={recentFinishedCount(total)}
          unit="件"
        />
      </h3>
      {open && (
        <>
          {paged && recent === null && <p className="tc-empty">正在读取…</p>}
          {tasks.length > 0 && (
            <ul className="tc-list">
              {tasks.map((task, index) => (
                <TaskRow
                  key={task.id}
                  task={task}
                  section="finished"
                  index={index}
                  meta={{ text: metaOf(task), warn: false }}
                  kit={kit}
                />
              ))}
            </ul>
          )}
          {recent !== null && recent.problem !== '' && (
            <p className="tc-note is-warn" role="alert">
              没能读到已结束的任务：{recent.problem}。收起「已结束」再展开试试
            </p>
          )}
          {history.rows.length > 0 && (
            <>
              <h4 className="tc-sub">审批记录</h4>
              <ul className="tc-list">
                {history.rows.map((card) => (
                  <PlainRow
                    key={card.approvalId}
                    title={historyTitle(card)}
                    meta={historyMeta(card, nameOf, kit.now)}
                    onClick={() => onOpenCard(card)}
                  />
                ))}
              </ul>
              {history.more && (
                <button
                  type="button"
                  className="tc-more"
                  onClick={() => setHistoryShown(historyShown + HISTORY_PAGE)}
                >
                  再看更早的
                </button>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
