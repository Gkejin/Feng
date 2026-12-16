/**
 * 新建、改定时任务的对话框：「填几项就关」的短操作用弹窗（界面架构重整第 48 行）。
 * 名字、做什么、派给谁、什么时候、错过了怎么办都在这一张里；改的时候只发改过的，不删了重建。
 * 保存没成的那句写在表单里，表单不关、刚填的字都留着。
 */
import { useId, useState, type FormEvent } from 'react';
import { SCHEDULE_CATCH_UP_LABELS, SCHEDULE_CATCH_UP_POLICIES } from '@feng/contracts';
import { Dialog, REGISTRY_MEMBERS, useMissingMembers, withoutMissing } from '@host';
import { draftReady, stepChoice, type Draft } from './editor-draft';
import { WhenField } from './WhenField';

export function ScheduleEditor({
  title,
  submitLabel,
  initial,
  busy,
  locked,
  problem,
  onCancel,
  onSubmit,
}: {
  /** 「新建定时任务」或「改定时任务」；也是表单的读屏名。 */
  readonly title: string;
  readonly submitLabel: string;
  readonly initial: Draft;
  /** 这张表单的保存正在等结果。 */
  readonly busy: boolean;
  /** 别的命令正在等结果：先不让存，免得两条命令的结果认串。 */
  readonly locked: boolean;
  readonly problem: string;
  readonly onCancel: () => void;
  readonly onSubmit: (draft: Draft) => void;
}) {
  const [draft, setDraft] = useState<Draft>(initial);
  const missing = useMissingMembers();
  const formId = useId();
  const ready = draftReady(draft);

  function save(event: FormEvent): void {
    event.preventDefault();
    if (!ready || busy || locked) return;
    onSubmit(draft);
  }

  return (
    <Dialog.Root open onOpenChange={(open) => (open || busy ? undefined : onCancel())}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog schedule-editor" aria-describedby={undefined}>
          <Dialog.Title className="dialog-title">{title}</Dialog.Title>
          <form className="schedule-form" aria-label={title} onSubmit={save}>
            <label className="field" htmlFor={`${formId}-name`}>
              <span className="field-label">名字</span>
              <input
                id={`${formId}-name`}
                className="field-input"
                placeholder="可以不填，列表里就用下面那句"
                value={draft.name}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              />
            </label>
            <label className="field" htmlFor={`${formId}-text`}>
              <span className="field-label">到点做什么</span>
              <textarea
                id={`${formId}-text`}
                className="field-input schedule-text-input"
                rows={3}
                required
                placeholder="比如：把昨天各成员交回的活汇总成一页日报"
                value={draft.text}
                onChange={(event) => setDraft({ ...draft, text: event.target.value })}
              />
            </label>
            <label className="field" htmlFor={`${formId}-member`}>
              <span className="field-label">派给谁</span>
              <select
                id={`${formId}-member`}
                className="field-input"
                value={draft.memberId}
                onChange={(event) => setDraft({ ...draft, memberId: event.target.value })}
              >
                {/* 没装的成员不列（走查 27）；已经派给它的那条照旧显示，不把旧数据改掉。 */}
                {REGISTRY_MEMBERS.filter(
                  (member) =>
                    member.id === draft.memberId || withoutMissing([member], missing).length > 0,
                ).map((member) => (
                  <option key={member.id} value={member.id}>
                    {member.name}
                  </option>
                ))}
                {REGISTRY_MEMBERS.some((member) => member.id === draft.memberId) ? null : (
                  <option value={draft.memberId}>未知成员</option>
                )}
              </select>
            </label>
            <WhenField
              idPrefix={formId}
              cron={draft.cron}
              onChange={(cron) => setDraft({ ...draft, cron })}
            />
            <fieldset className="field">
              <legend className="field-label">电脑关着或睡着，到点没跑成</legend>
              <div
                className="schedule-presets"
                role="radiogroup"
                aria-label="错过了怎么办"
                onKeyDown={(event) => {
                  const next = stepChoice(SCHEDULE_CATCH_UP_POLICIES, draft.catchUp, event.key);
                  if (next === null) return;
                  event.preventDefault();
                  setDraft({ ...draft, catchUp: next });
                  event.currentTarget
                    .querySelector<HTMLButtonElement>(`[data-value="${next}"]`)
                    ?.focus();
                }}
              >
                {SCHEDULE_CATCH_UP_POLICIES.map((value) => (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    data-value={value}
                    aria-checked={draft.catchUp === value}
                    tabIndex={draft.catchUp === value ? 0 : -1}
                    className={'schedule-segment' + (draft.catchUp === value ? ' is-selected' : '')}
                    onClick={() => setDraft({ ...draft, catchUp: value })}
                  >
                    {SCHEDULE_CATCH_UP_LABELS[value]}
                  </button>
                ))}
              </div>
            </fieldset>
            {problem !== '' ? (
              <p className="field-error" role="alert" data-testid="schedule-form-problem">
                {problem}
              </p>
            ) : null}
            <div className="dialog-actions">
              <button type="button" className="btn" disabled={busy} onClick={onCancel}>
                取消
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy || locked || !ready}>
                {busy ? '正在保存…' : submitLabel}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
