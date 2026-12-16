import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { ScheduleView } from '@feng/contracts';
import {
  messageOf,
  NoticeBar,
  onDispatchNotice,
  onDispatchState,
  REGISTRY_MEMBERS,
  serviceRef,
  useHost,
  useMissingMembers,
  useService,
  withoutMissing,
} from '@host';
import {
  COMMAND_REPLY_TIMEOUT_MS,
  failureText,
  isScheduleFailureNotice,
  noReplyOutcome,
  outcomeFromError,
  outcomeFromNotice,
  outcomeFromState,
  startCommand,
  type CommandOutcome,
  type PendingCommand,
  type ScheduleCommandOp,
} from './command-result';
import {
  CATCH_UP_LABELS,
  CATCH_UP_NO_REPLY_TEXT,
  catchUpOutcomeFromNotice,
  catchUpOutcomeFromState,
  catchUpSwitchLabel,
  catchUpText,
  startCatchUp,
  type CatchUp,
  type CatchUpCommand,
} from './catch-up-switch';
import {
  cronOfSimple,
  cronText,
  DEFAULT_CRON,
  nextRunLabel,
  REPEAT_OPTIONS,
  simpleWhenOf,
} from './cron-text';
import { lastRunTaskId, lastRunText, resultTaskOf } from './last-run';
import './schedule-center.css';

/** 定时任务中心：到点自动把一件活派给选定的成员。条目由派活后端存，这里只发命令、看状态。 */

interface Draft {
  readonly text: string;
  readonly memberId: string;
  readonly cron: string;
  readonly catchUp: CatchUp;
}

const LOCAL_TIMEZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai';

/**
 * 时区给人看的叫法：「Asia/Shanghai」这种编号普通用户看不懂，按界面语言取本地名（中国标准时间）；
 * 取不到本地名就写偏移（UTC+8），连偏移也取不到才退回编号。
 */
export function timezoneLabel(rawZone: string, locale = 'zh-CN'): string {
  // 后端新建不填时区时存 `local`（按本机时区算）：显示时换成本机的时区再取叫法。
  const zone = rawZone === 'local' ? LOCAL_TIMEZONE : rawZone;
  const part = (style: 'longGeneric' | 'long' | 'shortOffset'): string => {
    try {
      return (
        new Intl.DateTimeFormat(locale, { timeZone: zone, timeZoneName: style })
          .formatToParts(new Date())
          .find((item) => item.type === 'timeZoneName')?.value ?? ''
      );
    } catch {
      return '';
    }
  };
  // 没有本地名的时区，long 会给出「GMT+08:00」这种偏移写法，不算本地名。
  const named = [part('longGeneric'), part('long')].find(
    (name) => name !== '' && !/^(?:GMT|UTC)/u.test(name),
  );
  if (named !== undefined) return named;
  const offset = part('shortOffset');
  if (offset !== '') return offset.replace(/^GMT/u, 'UTC');
  return zone;
}

const LOCAL_TIMEZONE_LABEL = timezoneLabel(LOCAL_TIMEZONE);
const DEFAULT_MEMBER = REGISTRY_MEMBERS.find((member) => member.id === 'feng')?.id ?? 'feng';
const EMPTY_DRAFT: Draft = {
  text: '',
  memberId: DEFAULT_MEMBER,
  cron: DEFAULT_CRON,
  catchUp: 'latest',
};

/** 空清单时给的几个例子：点一下就带进新建表单，改改再存。 */
const EXAMPLES: readonly {
  readonly label: string;
  readonly text: string;
  readonly cron: string;
}[] = [
  { label: '每天早上 9 点整理今日待办', text: '整理今天要做的事，列成一页待办', cron: '0 9 * * *' },
  {
    label: '每周五下午 5 点汇总这周的文件',
    text: '汇总这周各成员交回的文件和结论，写成一页周报',
    cron: '0 17 * * 5',
  },
];

/**
 * 任务中心的「打开整页并定位到一件」口子：照名字和形状取，不引任务中心的代码；
 * 任务中心没装时取到 undefined，「看这次结果」不出。
 */
const OPEN_TASK = serviceRef<{
  readonly open: (taskId: string) => boolean;
  readonly find: (taskIds: readonly string[]) => Promise<readonly string[]>;
}>('task-board.open-task');

/** 成员名字：名单里查不到（被移走）写「未知成员」，跟界面别处同一个说法，不露内部编号。 */
function memberName(id: string): string {
  return REGISTRY_MEMBERS.find((member) => member.id === id)?.name ?? '未知成员';
}

/** now 由定时任务中心每分钟重算一次：开着过了午夜，「今天」「明天」跟着变。 */
function nextRunText(entry: ScheduleView, now: number): string {
  if (entry.paused) return '已暂停';
  const at = entry.nextRun === null ? Number.NaN : Date.parse(entry.nextRun);
  if (Number.isNaN(at)) return '排不出下一次，检查一下时间设置';
  return `下一次 ${nextRunLabel(at, now)}`;
}

/** 列表里的时间：认得出的写人话，认不出的写「自定义时间」，原来的写法放悬停。 */
function whenText(cron: string): { readonly text: string; readonly raw: string } {
  const text = cronText(cron);
  return text === cron.trim() ? { text: '自定义时间', raw: cron } : { text, raw: '' };
}

export function ScheduleCenter() {
  const [schedules, setSchedules] = useState<readonly ScheduleView[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState('');
  const [confirmRemove, setConfirmRemove] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const missing = useMissingMembers();
  // 「几点」没填完整（清空了、只敲了一半）时先记在这里，不改 cron：以前一清空就按 9:00 拼回，改不了时间（复审第四节）。
  // null 表示跟着 cron 显示；输入框是必填，空着点保存表单会挡下。
  const [timeDraft, setTimeDraft] = useState<string | null>(null);
  /** 新建表单里「高级：自己写定时写法」展没展开。 */
  const [advanced, setAdvanced] = useState(false);
  /** 保存没成的那句，写在表单里；表单不关、刚填的字都留着。 */
  const [formProblem, setFormProblem] = useState('');
  /** 暂停、继续、删除没成的那句，写在那一条下面。 */
  const [rowProblem, setRowProblem] = useState<{
    readonly id: string;
    readonly text: string;
  } | null>(null);
  const formId = useId();
  const host = useHost();
  // 「下一次 今天 18:30」「上次跑 昨天 09:00」跟着时间走：开着时一分钟重算一次，跟右栏那一行一样。
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  // 等结果的那条命令和它的半分钟上限；清单和提示推来时拿它对。
  const pending = useRef<PendingCommand | CatchUpCommand | null>(null);
  const pendingTimer = useRef<number | null>(null);
  const latestSchedules = useRef<readonly ScheduleView[]>([]);
  // 上次跑派出去的那几件还在不在任务中心：在的才出「看这次结果」；清单里上次跑的编号变了才再问。
  const openTask = useService(OPEN_TASK);
  const [found, setFound] = useState<ReadonlySet<string>>(() => new Set());
  const lastIds = schedules
    .map((entry) => lastRunTaskId(entry.id, entry.lastRun))
    .filter((id) => id !== '')
    .join('\n');
  useEffect(() => {
    if (openTask === undefined || lastIds === '') return undefined;
    let alive = true;
    openTask
      .find(lastIds.split('\n'))
      .then((ids) => {
        if (alive) setFound(new Set(ids));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [openTask, lastIds]);

  /** 认出这条命令成没成：成了收表单或确认，没成把原因写在表单里或那一条下面。 */
  const settle = useCallback(
    (command: PendingCommand | CatchUpCommand, outcome: CommandOutcome) => {
      if (pending.current !== command) return;
      pending.current = null;
      if (pendingTimer.current !== null) {
        window.clearTimeout(pendingTimer.current);
        pendingTimer.current = null;
      }
      setBusy('');
      if (command.op === 'schedule-add') {
        if (outcome.ok) {
          setDraft(null);
          setFormProblem('');
        } else {
          setFormProblem(outcome.text);
        }
        return;
      }
      if (outcome.ok) {
        setRowProblem(null);
        if (command.op === 'schedule-remove') setConfirmRemove('');
      } else {
        setRowProblem({ id: command.id, text: outcome.text });
      }
    },
    [],
  );

  useEffect(() => {
    let active = true;
    const offState = onDispatchState((view) => {
      if (!active) return;
      const next = view.schedules ?? [];
      latestSchedules.current = next;
      setSchedules(next);
      setLoaded(true);
      const command = pending.current;
      const outcome =
        command === null
          ? null
          : command.op === 'schedule-set-catchup'
            ? catchUpOutcomeFromState(command, next)
            : outcomeFromState(command, next);
      if (command !== null && outcome !== null) settle(command, outcome);
    });
    const offNotice = onDispatchNotice((event) => {
      if (!active) return;
      const command = pending.current;
      const outcome =
        command === null
          ? null
          : command.op === 'schedule-set-catchup'
            ? catchUpOutcomeFromNotice(command, event)
            : outcomeFromNotice(command, event);
      if (command !== null && outcome !== null) {
        settle(command, outcome);
      } else if (isScheduleFailureNotice(event.kind)) {
        setProblem(event.message);
      }
    });
    void host.dispatch.command('schedule-list', {}).catch((error: unknown) => {
      if (active) setProblem(`没能读到定时任务：${messageOf(error)}。关掉定时任务再打开试试`);
    });
    return () => {
      active = false;
      offState();
      offNotice();
      pending.current = null;
      if (pendingTimer.current !== null) window.clearTimeout(pendingTimer.current);
      pendingTimer.current = null;
    };
  }, [host, settle]);

  /** 发命令：送到了不算成，等插件推来的清单或提示认出结果；没送到当场算没成。 */
  const send = useCallback(
    (op: ScheduleCommandOp, id: string, payload: Record<string, unknown>, failText: string) => {
      const command = startCommand(op, id, latestSchedules.current, failText);
      pending.current = command;
      setBusy(command.key);
      if (op === 'schedule-add') setFormProblem('');
      else setRowProblem(null);
      if (pendingTimer.current !== null) window.clearTimeout(pendingTimer.current);
      pendingTimer.current = window.setTimeout(
        () => settle(command, noReplyOutcome(command)),
        COMMAND_REPLY_TIMEOUT_MS,
      );
      void host.dispatch.command(op, payload).catch((error: unknown) => {
        settle(command, outcomeFromError(command, messageOf(error)));
      });
    },
    [host, settle],
  );

  /** 切换错过补跑档位：和暂停、继续一样等清单认结果，没成写在那一条下面。 */
  const switchCatchUp = useCallback(
    (entry: ScheduleView) => {
      const command = startCatchUp(entry.id, entry.catchUp);
      pending.current = command;
      setBusy(command.key);
      setRowProblem(null);
      if (pendingTimer.current !== null) window.clearTimeout(pendingTimer.current);
      pendingTimer.current = window.setTimeout(
        () => settle(command, { ok: false, text: CATCH_UP_NO_REPLY_TEXT }),
        COMMAND_REPLY_TIMEOUT_MS,
      );
      void host.dispatch
        .command(command.op, { id: entry.id, catchUp: command.target })
        .catch((error: unknown) => {
          settle(command, { ok: false, text: failureText(command.failText, messageOf(error)) });
        });
    },
    [host, settle],
  );

  function openDraft(next: Draft): void {
    setDraft(next);
    setTimeDraft(null);
    setFormProblem('');
    // 「多久一次 + 几点」说不清的时间（例子或以后带进来的）才一开始就展开「高级」。
    setAdvanced(simpleWhenOf(next.cron) === null);
  }

  function save(event: FormEvent): void {
    event.preventDefault();
    if (draft === null || draft.text.trim() === '' || draft.cron.trim() === '') return;
    send(
      'schedule-add',
      '',
      {
        text: draft.text.trim(),
        memberId: draft.memberId,
        cron: draft.cron.trim(),
        timezone: LOCAL_TIMEZONE,
        sessionMode: 'new',
        catchUp: draft.catchUp,
      },
      '没能保存定时任务',
    );
  }

  const human = draft === null ? '' : cronText(draft.cron);
  const simple = draft === null ? null : simpleWhenOf(draft.cron);
  const understood = draft !== null && human !== draft.cron.trim();

  return (
    <div className="schedule-center" data-testid="schedule-center">
      <div className="schedule-toolbar">
        {/* 页面说明不挂灰色小字（走查第 81 条）：读屏照念，补做的选法在表单里看得到。 */}
        <p className="sr-only">
          到点自动安排成员干活。当时电脑关着或睡着，下次开机按你的设置补做。
        </p>
        {draft === null ? (
          <button type="button" className="btn btn-primary" onClick={() => openDraft(EMPTY_DRAFT)}>
            新建定时任务
          </button>
        ) : null}
      </div>

      {problem !== '' ? (
        <NoticeBar text={problem} tone="warning" role="alert" onClose={() => setProblem('')} />
      ) : null}

      {draft !== null ? (
        <form className="schedule-form" aria-label="新建定时任务" onSubmit={save}>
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
            </select>
          </label>
          <fieldset className="field">
            <legend className="field-label">什么时候</legend>
            {/* 平常只选「多久一次」和「几点」；cron 写法收在「高级」里（2026-12-14 真机走查：一般人看不懂 0 9 * * *）。 */}
            <div className="schedule-when">
              <select
                className="field-input"
                aria-label="多久一次"
                value={simple?.repeat ?? ''}
                onChange={(event) =>
                  setDraft({
                    ...draft,
                    cron: cronOfSimple({
                      repeat: event.target.value,
                      time: simple === null || simple.time === '' ? '09:00' : simple.time,
                    }),
                  })
                }
              >
                {simple === null ? <option value="">按高级里写的时间</option> : null}
                {REPEAT_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              {simple !== null && simple.repeat !== 'hourly' ? (
                <input
                  type="time"
                  className="field-input schedule-time-input"
                  aria-label="几点"
                  required
                  value={timeDraft ?? simple.time}
                  onChange={(event) => {
                    const time = event.target.value;
                    if (!/^\d{1,2}:\d{2}$/u.test(time)) {
                      setTimeDraft(time);
                      return;
                    }
                    setTimeDraft(null);
                    setDraft({ ...draft, cron: cronOfSimple({ repeat: simple.repeat, time }) });
                  }}
                />
              ) : null}
            </div>
            <details
              className="schedule-advanced"
              open={advanced}
              onToggle={(event) => setAdvanced(event.currentTarget.open)}
            >
              <summary>高级：自己写定时写法</summary>
              <input
                className="field-input schedule-cron-input"
                aria-label="自定义时间（高级写法）"
                spellCheck={false}
                value={draft.cron}
                onChange={(event) => {
                  setTimeDraft(null);
                  setDraft({ ...draft, cron: event.target.value });
                }}
              />
            </details>
            <p className="field-hint" aria-live="polite">
              {understood
                ? `${human}，按这台电脑的时间（${LOCAL_TIMEZONE_LABEL}）`
                : `高级写法：依次写分、时、日、月、星期，比如「30 8 * * 1-5」是工作日 8:30；保存时会核对写法，按这台电脑的时间（${LOCAL_TIMEZONE_LABEL}）`}
            </p>
          </fieldset>
          <fieldset className="field">
            <legend className="field-label">电脑关着或睡着错过了</legend>
            <div className="schedule-presets" role="radiogroup">
              {(['latest', 'skip'] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={draft.catchUp === value}
                  className={'schedule-segment' + (draft.catchUp === value ? ' is-selected' : '')}
                  onClick={() => setDraft({ ...draft, catchUp: value })}
                >
                  {CATCH_UP_LABELS[value]}
                </button>
              ))}
            </div>
          </fieldset>
          {formProblem !== '' ? (
            <p className="field-error" role="alert" data-testid="schedule-form-problem">
              {formProblem}
            </p>
          ) : null}
          <div className="dialog-actions">
            <button
              type="button"
              className="btn"
              onClick={() => {
                setDraft(null);
                setFormProblem('');
              }}
            >
              取消
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={busy === 'add' || draft.text.trim() === '' || draft.cron.trim() === ''}
            >
              {busy === 'add' ? '正在保存…' : '保存'}
            </button>
          </div>
        </form>
      ) : null}

      {!loaded ? (
        <p className="schedule-empty">正在读定时任务…</p>
      ) : schedules.length === 0 && draft === null ? (
        <div className="schedule-empty">
          <p>还没有定时任务。可以从例子开始，点一下带进表单，改好再存：</p>
          <div className="schedule-examples">
            {EXAMPLES.map((example) => (
              <button
                key={example.label}
                type="button"
                className="schedule-segment"
                onClick={() =>
                  openDraft({ ...EMPTY_DRAFT, text: example.text, cron: example.cron })
                }
              >
                {example.label}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <ul className="schedule-list" aria-label="定时任务">
          {schedules.map((entry) => {
            const name = entry.text || '（没写做什么）';
            const when = whenText(entry.cron);
            const resultId =
              openTask === undefined ? '' : resultTaskOf(entry.id, entry.lastRun, found);
            return (
              <li key={entry.id} className={entry.paused ? 'is-paused' : undefined}>
                <div className="schedule-main">
                  <p className="schedule-title">{name}</p>
                  <span className="schedule-meta">
                    <span title={when.raw === '' ? undefined : when.raw}>{when.text}</span>
                    {/* 每条标出按哪个时区算的：存的时候记下的那个，老存档没记就是这台电脑的。 */}
                    {`（${timezoneLabel(entry.timezone || LOCAL_TIMEZONE)}） · 派给 ${memberName(entry.memberId)} · ${nextRunText(entry, now)} · ${lastRunText(entry.lastRun, now)} · ${catchUpText(entry.catchUp)}`}
                    {resultId !== '' && (
                      <>
                        {' · '}
                        <button
                          type="button"
                          className="link-btn"
                          aria-label={`看这次结果：${name}`}
                          onClick={() => {
                            if (openTask?.open(resultId) === true) return;
                            setRowProblem({
                              id: entry.id,
                              text: '没能打开任务中心，从左栏底的「任务中心」进去找这件',
                            });
                          }}
                        >
                          看这次结果
                        </button>
                      </>
                    )}
                  </span>
                  {rowProblem?.id === entry.id ? (
                    <p className="field-error" role="alert" data-testid="schedule-row-problem">
                      {rowProblem.text}
                    </p>
                  ) : null}
                </div>
                {confirmRemove === entry.id ? (
                  <div
                    className="schedule-actions"
                    role="group"
                    aria-label={`确认删除定时任务「${name}」`}
                  >
                    <span className="schedule-confirm">
                      删除后到点不再派活，已经派出去的不受影响；删了找不回来
                    </span>
                    <button
                      type="button"
                      className="btn btn-danger"
                      disabled={busy !== ''}
                      onClick={() =>
                        send('schedule-remove', entry.id, { id: entry.id }, '没能删除定时任务')
                      }
                    >
                      删除
                    </button>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        setConfirmRemove('');
                        if (rowProblem?.id === entry.id) setRowProblem(null);
                      }}
                    >
                      不删
                    </button>
                  </div>
                ) : (
                  <div className="schedule-actions">
                    <button
                      type="button"
                      className="btn"
                      aria-label={`${entry.paused ? '继续' : '暂停'}定时任务「${name}」`}
                      disabled={busy !== ''}
                      onClick={() =>
                        send(
                          entry.paused ? 'schedule-resume' : 'schedule-pause',
                          entry.id,
                          { id: entry.id },
                          entry.paused ? '没能继续定时任务' : '没能暂停定时任务',
                        )
                      }
                    >
                      {entry.paused ? '继续' : '暂停'}
                    </button>
                    <button
                      type="button"
                      className="btn"
                      aria-label={`定时任务「${name}」${catchUpSwitchLabel(entry.catchUp)}`}
                      disabled={busy !== ''}
                      onClick={() => switchCatchUp(entry)}
                    >
                      {catchUpSwitchLabel(entry.catchUp)}
                    </button>
                    <button
                      type="button"
                      className="link-btn"
                      aria-label={`删除定时任务「${name}」`}
                      disabled={busy !== ''}
                      onClick={() => setConfirmRemove(entry.id)}
                    >
                      删除
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
