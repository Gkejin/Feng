import { useEffect, useMemo, useState } from 'react';
import {
  APPROVALS,
  dayLabel,
  decidedCards,
  EMPTY_APPROVALS_STORE,
  useHost,
  useService,
  useStore,
  type ApprovalCard,
} from '@host';
import type { CenterData, CenterTaskItem } from './session';
import { PlainRow, TaskRow, type RowKit } from './CenterRows';
import { fetchFinishedPage } from './center-actions';
import {
  appendFinishedPage,
  doerOf,
  FINISHED_PAGE,
  finishedOrder,
  isFinishedTask,
} from './center-view';
import { HISTORY_PAGE, historyMeta, historyPage, historyTitle } from './approval-history';

interface Pages {
  readonly tasks: readonly CenterTaskItem[];
  readonly page: number;
  readonly problem: string;
}

/**
 * 已结束：默认收起；展开先露最近 20 件，「再看 20 件」按页取。
 * 新后端只发没结束的件、已结束的按页要；老后端整份都发，就在本地切页。
 * 审批记录自己从审批服务取：先列 20 张，「再看更早的」每次多 20 张；decided 只用来判断整组出不出。
 */
export function FinishedSection({
  center,
  decided,
  kit,
  nameOf,
  onOpenCard,
}: {
  readonly center: CenterData;
  readonly decided: readonly ApprovalCard[];
  readonly kit: RowKit;
  readonly nameOf: (memberId: string) => string;
  /** 审批记录点了回到批它的那段对话。 */
  readonly onOpenCard: (card: ApprovalCard) => void;
}) {
  const host = useHost();
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState(FINISHED_PAGE);
  const [pages, setPages] = useState<Pages | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const paged = center.finishedTotal >= 0;
  const local = useMemo(
    () =>
      paged
        ? []
        : center.tasks
            .filter((task) => !task.container && isFinishedTask(task))
            .sort(finishedOrder),
    [center.tasks, paged],
  );
  const total = paged ? center.finishedTotal : local.length;
  const approvals = useStore(useService(APPROVALS)?.store ?? EMPTY_APPROVALS_STORE);
  const [historyShown, setHistoryShown] = useState(HISTORY_PAGE);
  // 多取一张只为知道还有没有更早的。
  const history = historyPage(decidedCards(approvals, historyShown + 1), historyShown);

  // 展开着时已结束的件数变了（刚做完、刚取消）就重取第一页；取回来之前照旧显示上一份，不闪。
  useEffect(() => {
    if (!open || !paged) return undefined;
    let alive = true;
    void fetchFinishedPage(host, 1).then((result) => {
      if (!alive) return;
      setPages((current) =>
        result.ok
          ? { tasks: result.tasks, page: 1, problem: '' }
          : { tasks: current?.tasks ?? [], page: current?.page ?? 0, problem: result.reason },
      );
    });
    return () => {
      alive = false;
    };
  }, [open, paged, center.finishedTotal, host]);

  if (total <= 0 && decided.length === 0) return null;

  async function more(): Promise<void> {
    if (!paged) {
      setShown(shown + FINISHED_PAGE);
      return;
    }
    const next = (pages?.page ?? 0) + 1;
    setLoadingMore(true);
    const result = await fetchFinishedPage(host, next);
    setLoadingMore(false);
    setPages((current) =>
      result.ok
        ? { tasks: appendFinishedPage(current?.tasks ?? [], result.tasks), page: next, problem: '' }
        : { tasks: current?.tasks ?? [], page: current?.page ?? 0, problem: result.reason },
    );
  }

  const tasks = paged ? (pages?.tasks ?? []) : local.slice(0, shown);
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
        <button
          type="button"
          className="tc-fold"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <span className="tc-head-name">已结束</span>
          <span className="tc-count">{Math.max(0, total)}</span>
        </button>
      </h3>
      {open && (
        <>
          {paged && pages === null && <p className="tc-empty">正在读取…</p>}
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
          {pages !== null && pages.problem !== '' && (
            <p className="tc-note is-warn" role="alert">
              没能读到已结束的任务：{pages.problem}。收起「已结束」再展开试试
            </p>
          )}
          {tasks.length < total && (pages !== null || !paged) && (
            <button
              type="button"
              className="tc-more"
              aria-busy={loadingMore}
              disabled={loadingMore}
              onClick={() => void more()}
            >
              {loadingMore
                ? '正在读取…'
                : `再看 ${String(Math.min(FINISHED_PAGE, total - tasks.length))} 件`}
            </button>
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
