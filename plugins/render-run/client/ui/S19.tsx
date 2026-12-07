import { useRef, useState } from 'react';
import { clock, Icon, Popover, useRequiredService, RENDER_RUN_SEND, type SlotProps } from '@host';
import { useS19, type RestoreOption, type S19Data } from './session';
import { restoreGate } from './restore-gate';

type UserProps = SlotProps['timeline.user-actions'];
type NoticeProps = SlotProps['timeline.rewound-notice'];

/** 文件那项的状况：正在查、能退（恢复点的时间）、退不了（后果行就是原因）。 */
export type FileState =
  | { readonly kind: 'checking' }
  | { readonly kind: 'ok'; readonly at: number }
  | { readonly kind: 'no'; readonly text: string };

const CHECKING = '正在查文件能不能退回…';

/**
 * 菜单打开时问回来的结果写成文件那项的后果（规格 01 第 82 行）：还没问到这一次的结果算正在查；
 * 没等到回应写「没能查到恢复点」并说下一步，别的原因后面接「文件退不了」。
 */
export function fileStateOf(
  option: RestoreOption | undefined,
  askedAt: number,
  memberId: string,
  askError: string,
): FileState {
  if (memberId === '') {
    return { kind: 'no', text: '这句之前没有恢复点，文件退不了' };
  }
  if (askError !== '') {
    return { kind: 'no', text: `没能查到恢复点：${askError}，关掉菜单再打开试试` };
  }
  if (option === undefined || option.checkedAt < askedAt) {
    return { kind: 'checking' };
  }
  if (option.ok) {
    return { kind: 'ok', at: option.createdAt };
  }
  if (option.retry) {
    return {
      kind: 'no',
      text: `没能查到恢复点：${option.reason || '等太久没回应'}，关掉菜单再打开试试`,
    };
  }
  return { kind: 'no', text: `${option.reason || '这句之前没有恢复点'}，文件退不了` };
}

type Mode = 'code' | 'conversation' | 'both';

interface Choice {
  readonly mode: Mode;
  readonly name: string;
  readonly why: string;
  /** 点了以后就地确认那行的提醒：退回的文件、收起的对话都不可撤回。 */
  readonly warn: string;
  readonly action: string;
  readonly ready: boolean;
}

/** 三项的后果按查到的恢复点照实写；count 是从这句起要收起的条数（含这句）。 */
export function choicesFor(file: FileState, count: number): readonly Choice[] {
  const n = String(count);
  const fileWhy =
    file.kind === 'checking'
      ? CHECKING
      : file.kind === 'no'
        ? file.text
        : `文件退回 ${clock(file.at)} 的样子，对话不动；你批准了才退`;
  const bothWhy =
    file.kind === 'checking'
      ? CHECKING
      : file.kind === 'no'
        ? '文件退不了，只能还原对话'
        : `从这句起的 ${n} 条马上收起；文件你批准了才退回 ${clock(file.at)} 的样子，没退成对话也照样收起`;
  return [
    {
      mode: 'code',
      name: '只还原文件',
      why: fileWhy,
      warn: '退回的文件不可撤回',
      action: '还原文件',
      ready: file.kind === 'ok',
    },
    {
      mode: 'conversation',
      name: '只还原对话',
      why: `从这句起的 ${n} 条收起，能展开看，成员不再记得；文件不动`,
      warn: '收起不可撤回，内容还能展开看',
      action: `收起 ${n} 条`,
      ready: true,
    },
    {
      mode: 'both',
      name: '文件和对话都还原',
      why: bothWhy,
      warn: '退回的文件和收起都不可撤回',
      action: '都还原',
      ready: file.kind === 'ok',
    },
  ];
}

/**
 * 退文件那一行：等批准时说在等，退完照结果说；退文件的方式不在 modes 里就不说。
 * 退成的时间用这句话的时间：恢复点就钉在这句话上。
 */
export function fileNote(state: S19Data, messageId: string, modes: readonly string[]): string {
  const restoring = state.restoring;
  if (restoring !== null && restoring.messageId === messageId && modes.includes(restoring.mode)) {
    return '等你批准退回文件，批准前文件不动';
  }
  const done = [...state.restores]
    .reverse()
    .find(
      (item) => item.messageId === messageId && modes.includes(item.mode) && item.file !== null,
    );
  if (done === undefined || done.file === null) {
    return '';
  }
  return done.file.ok
    ? `文件退回到了 ${clock(done.at)} 的样子`
    : done.file.reason || '没能退回文件：原因不明，文件没动';
}

/** 收起那一行上面：文件和对话都还原时，退文件在等批准、退成了还是没退成。 */
export function RewoundNotice({ messageId }: NoticeProps) {
  const state = useS19();
  const text = fileNote(state, messageId, ['both']);
  return text === '' ? null : (
    <p className="entry-notice" data-kind="restore">
      {text}
    </p>
  );
}

/**
 * 你说的话右上角：回到这句之前、改了重发、从这句分出新对话。还原菜单选中后要给一次明确确认。
 * 每句话都有这三个同名按钮，读屏名后面带上这句的时间分清是哪句；悬停提示不带。
 * 菜单一打开就问这句能不能退文件，问到之前文件两项不能点；有成员在回话时三项都不能点。
 */
export function UserActions({
  userId,
  sessionId,
  memberId,
  at,
  laterCount,
  running,
  onStop,
  onEdit,
  onFork,
}: UserProps) {
  const send = useRequiredService(RENDER_RUN_SEND);
  const state = useS19();
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<Mode | null>(null);
  const [error, setError] = useState('');
  const [askedAt, setAskedAt] = useState(0);
  const [askError, setAskError] = useState('');
  const [restoring, setRestoring] = useState(false);
  const gate = useRef(restoreGate());
  const which = `（${clock(at)}）`;
  const target = { sessionId, memberId, messageId: userId, at };
  const file = fileStateOf(state.restoreOptions[userId], askedAt, memberId, askError);
  const choices = choicesFor(file, laterCount + 1);
  const blocked = running
    ? '有成员正在回话，先停下才能还原'
    : state.restoring !== null
      ? '上一次退回文件还在等你批准，批完才能再还原'
      : '';
  const note = fileNote(state, userId, ['code']);
  const onOpenChange = (next: boolean): void => {
    setOpen(next);
    setPicked(null);
    setError('');
    if (!next || memberId === '') {
      return;
    }
    setAskError('');
    setAskedAt(Date.now());
    send.restoreOptions(target).catch((failure: unknown) => {
      setAskError(failure instanceof Error ? failure.message : String(failure));
    });
  };
  const run = async (choice: Choice): Promise<void> => {
    // 上一次还原还没回话时再点不发：发两遍就退两次。
    const sent = gate.current(() => send.restore(target, choice.mode));
    if (sent === null) return;
    setError('');
    setRestoring(true);
    try {
      await sent;
      setOpen(false);
      setPicked(null);
    } catch (failure) {
      setError(
        '没能回到这句之前：' +
          (failure instanceof Error ? failure.message : String(failure)) +
          `。再点一次「${choice.action}」试试`,
      );
    } finally {
      setRestoring(false);
    }
  };
  return (
    <>
      <div className={open ? 'user-actions is-open' : 'user-actions'}>
        <Popover.Root open={open} onOpenChange={onOpenChange}>
          <Popover.Trigger asChild>
            <button
              type="button"
              className="icon-btn"
              aria-label={'回到这句之前' + which}
              title="回到这句之前"
            >
              <Icon name="undo" small />
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              className="popover restore-popover"
              side="bottom"
              align="end"
              sideOffset={8}
              collisionPadding={16}
            >
              <b className="restore-title">回到这句之前</b>
              {blocked !== '' && (
                <p className="restore-blocked" role="status">
                  {blocked}
                  {running && (
                    <button type="button" className="link-btn" onClick={onStop}>
                      停下这一轮
                    </button>
                  )}
                </p>
              )}
              {choices.map((choice) => {
                const usable = blocked === '' && choice.ready;
                return (
                  <div key={choice.mode} className="restore-choice">
                    <button
                      type="button"
                      className="restore-option"
                      aria-disabled={!usable}
                      onClick={() => {
                        if (usable) setPicked(choice.mode);
                      }}
                    >
                      <span>{choice.name}</span>
                      <small>{choice.why}</small>
                    </button>
                    {usable && picked === choice.mode && (
                      <div className="restore-confirm">
                        <small className="restore-warn">{choice.warn}</small>
                        <button
                          type="button"
                          className="btn"
                          disabled={restoring}
                          onClick={() => void run(choice)}
                        >
                          {choice.action}
                        </button>
                        <button
                          type="button"
                          className="link-btn"
                          autoFocus
                          onClick={() => setPicked(null)}
                        >
                          先不还原
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
              {error !== '' && (
                <p className="restore-error" role="alert">
                  {error}
                </p>
              )}
              <Popover.Arrow className="popover-arrow" />
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
        <button
          type="button"
          className="icon-btn"
          aria-label={'改了重发' + which}
          title="改了重发"
          onClick={onEdit}
        >
          <Icon name="pencil" small />
        </button>
        {onFork !== undefined && (
          <button
            type="button"
            className="icon-btn"
            aria-label={'从这句分出新对话' + which}
            title="从这句分出新对话"
            onClick={onFork}
          >
            <Icon name="branch" small />
          </button>
        )}
      </div>
      {note !== '' && (
        <p className="entry-notice" data-kind="restore">
          {note}
        </p>
      )}
      <span hidden data-user-id={userId} />
    </>
  );
}
