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
import { doerOf, FINISHED_PAGE, finishedOrder, isFinishedTask, withLocated } from './center-view';
import { HISTORY_PAGE, historyMeta, historyPage, historyTitle } from './approval-history';

interface Pages {
  readonly tasks: readonly CenterTaskItem[];
  readonly page: number;
  readonly problem: string;
}

/** 一共几页：至少 1 页。 */
export function finishedPageCount(total: number): number {
  return Math.max(1, Math.ceil(Math.max(0, total) / FINISHED_PAGE));
}

/**
 * 已结束：默认收起；展开露最近 20 件，下面「上一页 / 第 n / m 页 / 下一页」一页一页翻，
 * 一次只摆 20 行（2026-12-14 真机走查：已结束堆了 2000 多件，一路「再看」越拉越长）。
 * 新后端只发没结束的件、已结束的按页要；老后端整份都发，就在本地切页。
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
  /** 翻到第几页，从 1 数。 */
  const [page, setPage] = useState(1);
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
  const pageCount = finishedPageCount(total);
  // 件数少了（清掉一批）翻到的页不在了，就退回最后一页。
  const current = Math.min(page, pageCount);
  const approvals = useStore(useService(APPROVALS)?.store ?? EMPTY_APPROVALS_STORE);
  const [historyShown, setHistoryShown] = useState(HISTORY_PAGE);
  // 多取一张只为知道还有没有更早的。
  const history = historyPage(decidedCards(approvals, historyShown + 1), historyShown);

  // 展开着时翻页，或已结束的件数变了（刚做完、刚取消），就取这一页；取回来之前照旧显示上一份，不闪。
  useEffect(() => {
    if (!open || !paged) return undefined;
    let alive = true;
    setLoadingMore(true);
    void fetchFinishedPage(host, current).then((result) => {
      if (!alive) return;
      setLoadingMore(false);
      setPages((before) =>
        result.ok
          ? { tasks: result.tasks, page: current, problem: '' }
          : { tasks: before?.tasks ?? [], page: before?.page ?? 0, problem: result.reason },
      );
    });
    return () => {
      alive = false;
    };
  }, [open, paged, current, center.finishedTotal, host]);

  if (total <= 0 && decided.length === 0) return null;

  const start = (current - 1) * FINISHED_PAGE;
  const loaded = paged ? (pages?.tasks ?? []) : local.slice(start, start + FINISHED_PAGE);
  // 定位插在最上面的那件只在第一页露。
  const tasks = current === 1 ? withLocated(loaded, located) : loaded;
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
          {pageCount > 1 && (pages !== null || !paged) && (
            <nav className="tc-pager" aria-label="已结束翻页">
              <button
                type="button"
                className="tc-more"
                disabled={current <= 1 || loadingMore}
                onClick={() => setPage(current - 1)}
              >
                上一页
              </button>
              <span className="tc-pager-at" aria-live="polite" aria-busy={loadingMore}>
                {loadingMore ? '正在读取…' : `第 ${String(current)} / ${String(pageCount)} 页`}
              </span>
              <button
                type="button"
                className="tc-more"
                disabled={current >= pageCount || loadingMore}
                onClick={() => setPage(current + 1)}
              >
                下一页
              </button>
              {current > 1 && (
                <button
                  type="button"
                  className="tc-more"
                  disabled={loadingMore}
                  onClick={() => setPage(1)}
                >
                  回到最近的
                </button>
              )}
            </nav>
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
