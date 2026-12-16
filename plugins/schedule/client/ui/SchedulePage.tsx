/**
 * 定时任务页：中栏整页（页头、内容宽度由宿主的整页外框给，和任务中心、资料库同一套），走查 80、48。
 * 页头右边「新建定时任务」；页体四态：正在读、读不到（带重试）、还没有（一句话加新建和两个例子）、清单。
 * 新建、改用弹窗（填几项就关），删除先确认；立即跑一次、开关、历次结果都在行上。
 */
import { useEffect, useState } from 'react';
import { listPhase, NoticeBar, PageActions, useHost } from '@host';
import { addPayloadOf, draftOf, EMPTY_DRAFT, EXAMPLES, patchOf, type Draft } from './editor-draft';
import { ScheduleDeleteDialog } from './ScheduleDeleteDialog';
import { ScheduleEditor } from './ScheduleEditor';
import { ScheduleRow } from './ScheduleRow';
import type { ScheduleItem } from './schedule-data';
import { rowView } from './schedule-row';
import { useSchedules } from './use-schedules';
import './schedule-center.css';

/** 弹窗开着哪一个：新建（带草稿）、改哪一条、删哪一条。 */
type Editing =
  | { readonly kind: 'new'; readonly draft: Draft }
  | { readonly kind: 'edit'; readonly item: ScheduleItem }
  | { readonly kind: 'delete'; readonly item: ScheduleItem }
  | null;

export function SchedulePage() {
  const host = useHost();
  const model = useSchedules();
  const [editing, setEditing] = useState<Editing>(null);
  /** 弹窗里那句没成的原因；弹窗不关，刚填的字都留着。 */
  const [dialogProblem, setDialogProblem] = useState('');
  // 「下一次 今天 18:30」「上次 昨天 09:00」跟着时间走：开着时一分钟重算一次，过了午夜「今天」跟着变。
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  // 清单推来时开着的弹窗跟上：改着的那条被删了就关掉。
  const liveItem =
    editing === null || editing.kind === 'new'
      ? null
      : (model.schedules.find((item) => item.id === editing.item.id) ?? null);
  useEffect(() => {
    if (editing !== null && editing.kind !== 'new' && liveItem === null && model.busy === '') {
      setEditing(null);
    }
  }, [editing, liveItem, model.busy]);

  const phase = listPhase({
    loaded: model.loaded,
    error: model.loaded ? '' : model.loadError,
    count: model.schedules.length,
  });

  function open(next: Editing): void {
    setDialogProblem('');
    setEditing(next);
  }

  function close(): void {
    setDialogProblem('');
    setEditing(null);
  }

  /** 弹窗里的命令：成了关弹窗，没成把原因写在弹窗里。 */
  const settleDialog = (outcome: { readonly ok: boolean; readonly text?: string }): void => {
    if (outcome.ok) close();
    else setDialogProblem(outcome.text ?? '');
  };

  function save(draft: Draft): void {
    if (editing?.kind === 'new') {
      model.send('schedule-add', '', addPayloadOf(draft), '没能保存定时任务', {
        onDone: settleDialog,
      });
      return;
    }
    if (editing?.kind !== 'edit') return;
    const item = liveItem ?? editing.item;
    const patch = patchOf(item, draft);
    if (Object.keys(patch).length === 0) {
      close();
      return;
    }
    model.send('schedule-update', item.id, { id: item.id, ...patch }, '没能改定时任务', {
      patch,
      onDone: settleDialog,
    });
  }

  function openSession(sessionId: string): boolean {
    // 先收起整页回到对话，再请对话列表跳过去；没人接（对话插件没开）回 false，就地说一句。
    if (!host.navigation.request('session', { sessionId })) return false;
    host.layout.show('center');
    return true;
  }

  return (
    <div className="schedule-page">
      <div className="page-content schedule-center" data-testid="schedule-center">
        <PageActions>
          <button
            type="button"
            className="btn btn-primary"
            data-testid="schedule-new"
            onClick={() => open({ kind: 'new', draft: EMPTY_DRAFT })}
          >
            新建定时任务
          </button>
        </PageActions>

        {model.problem !== '' ? (
          <NoticeBar
            text={model.problem}
            tone="warning"
            role="alert"
            onClose={model.clearProblem}
          />
        ) : null}

        {phase === 'loading' ? (
          <p className="schedule-empty" role="status">
            正在读定时任务…
          </p>
        ) : phase === 'error' ? (
          <div className="schedule-empty" role="alert">
            <p>{model.loadError}。</p>
            <div className="schedule-examples">
              <button type="button" className="btn" onClick={model.reload}>
                再读一次
              </button>
            </div>
          </div>
        ) : phase === 'empty' ? (
          <div className="schedule-empty">
            <p>
              还没有定时任务。定好几点做什么、派给谁，到点风就自动派活。可以从例子开始，点一下带进表单，改好再存：
            </p>
            <div className="schedule-examples">
              {EXAMPLES.map((example) => (
                <button
                  key={example.label}
                  type="button"
                  className="schedule-segment"
                  onClick={() => open({ kind: 'new', draft: example.draft })}
                >
                  {example.label}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <ul className="schedule-list" aria-label="定时任务">
            {model.schedules.map((item) => {
              const title = rowView(item, now).title;
              return (
                <ScheduleRow
                  key={item.id}
                  item={item}
                  now={now}
                  busy={model.busy}
                  note={model.rowNote?.id === item.id ? model.rowNote : null}
                  onRunNow={() =>
                    model.send('schedule-run-now', item.id, { id: item.id }, `「${title}」没跑起来`)
                  }
                  onToggle={() =>
                    model.send(
                      item.paused ? 'schedule-resume' : 'schedule-pause',
                      item.id,
                      { id: item.id },
                      item.paused ? '没能继续定时任务' : '没能暂停定时任务',
                    )
                  }
                  onEdit={() => open({ kind: 'edit', item })}
                  onDelete={() => open({ kind: 'delete', item })}
                  onOpenSession={openSession}
                  onDismissNote={model.clearRowNote}
                />
              );
            })}
          </ul>
        )}

        {editing?.kind === 'new' ? (
          <ScheduleEditor
            title="新建定时任务"
            submitLabel="保存"
            initial={editing.draft}
            busy={model.busy === 'add'}
            locked={model.busy !== ''}
            problem={dialogProblem}
            onCancel={close}
            onSubmit={save}
          />
        ) : null}
        {editing?.kind === 'edit' ? (
          <ScheduleEditor
            key={editing.item.id}
            title="改定时任务"
            submitLabel="保存修改"
            initial={draftOf(liveItem ?? editing.item)}
            busy={model.busy === `update:${editing.item.id}`}
            locked={model.busy !== ''}
            problem={dialogProblem}
            onCancel={close}
            onSubmit={save}
          />
        ) : null}
        {editing?.kind === 'delete' ? (
          <ScheduleDeleteDialog
            title={rowView(liveItem ?? editing.item, now).title}
            busy={model.busy === `remove:${editing.item.id}`}
            locked={model.busy !== ''}
            problem={dialogProblem}
            onCancel={close}
            onConfirm={() =>
              model.send(
                'schedule-remove',
                editing.item.id,
                { id: editing.item.id },
                '没能删除定时任务',
                {
                  onDone: settleDialog,
                },
              )
            }
          />
        ) : null}
      </div>
    </div>
  );
}
