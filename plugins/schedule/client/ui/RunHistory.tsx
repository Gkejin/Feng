/**
 * 一条定时任务的历次结果：新的在前，每次一行「什么时候 · 怎么跑起来的 · 成没成」，点开看这次的结果正文；
 * 这次跑在哪段对话里，能跳就给「到那段对话」（走宿主的 session 跳转，没人接就就地说一句）。
 * 一次最多先列 10 次，多的点「再看 10 次」，免得 50 次一下全铺开。
 */
import { useState } from 'react';
import { FoldToggle, Markdown } from '@host';
import { RUN_STATUS_LABELS, runBody, runSummary } from './run-history';
import type { RunItem } from './schedule-data';
import { StatusMark } from './StatusMark';

export const RUN_PAGE = 10;

export function RunHistory({
  runs,
  now,
  onOpenSession,
}: {
  readonly runs: readonly RunItem[];
  readonly now: number;
  /** 跳到这次跑的那段对话；跳不过去回 false。 */
  readonly onOpenSession: (sessionId: string) => boolean;
}) {
  const [shown, setShown] = useState(RUN_PAGE);
  const [open, setOpen] = useState('');
  const [jumpProblem, setJumpProblem] = useState('');
  if (runs.length === 0) {
    return (
      <p className="schedule-runs-empty">
        还没跑过。到点或点「立即跑一次」以后，每次的结果都列在这里。
      </p>
    );
  }
  return (
    <div className="schedule-runs">
      <ol className="schedule-run-list" aria-label="历次结果">
        {runs.slice(0, shown).map((run) => {
          const expanded = open === run.id;
          const bodyId = `schedule-run-${run.id}`;
          return (
            <li key={run.id} className="schedule-run" data-status={run.status}>
              <div className="schedule-run-head">
                <StatusMark kind={run.status} label={RUN_STATUS_LABELS[run.status]} decorative />
                <FoldToggle
                  className="schedule-run-toggle"
                  open={expanded}
                  aria-controls={bodyId}
                  label={runSummary(run, now)}
                  onToggle={() => {
                    setJumpProblem('');
                    setOpen(expanded ? '' : run.id);
                  }}
                />
              </div>
              {expanded ? (
                <div className="schedule-run-body" id={bodyId}>
                  <Markdown source={runBody(run)} />
                  {run.sessionId === '' ? null : (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        if (!onOpenSession(run.sessionId)) {
                          setJumpProblem(
                            '没能跳到那段对话：对话列表这会儿没接上，从左栏找「定时：」开头的那段',
                          );
                        }
                      }}
                    >
                      到那段对话
                    </button>
                  )}
                  {jumpProblem === '' ? null : (
                    <p className="field-error" role="alert">
                      {jumpProblem}
                    </p>
                  )}
                </div>
              ) : null}
            </li>
          );
        })}
      </ol>
      {runs.length > shown ? (
        <button
          type="button"
          className="btn schedule-runs-more"
          onClick={() => setShown(shown + RUN_PAGE)}
        >
          再看 {Math.min(RUN_PAGE, runs.length - shown)} 次（还有 {runs.length - shown} 次）
        </button>
      ) : null}
    </div>
  );
}
