import { Fragment, useEffect, useState, type ReactNode } from 'react';
import {
  asDict,
  clock,
  count,
  HealthCard,
  onlyNotInstalled,
  summaryLine,
  Icon,
  list,
  Markdown,
  messageOf,
  PathLink,
  senderNameParts,
  shortName,
  Slot,
  splitAttachments,
  text,
  useDisclosure,
  useHealthCard,
  useHost,
  useNow,
  withAttachments,
  type MemberLook,
  type TimelineItem,
} from '@host';
import { AUTO_SENT_ICONS, AUTO_SENT_LABELS, autoSentBy } from './auto-sent';
import type { AppEntry, AskEntry, Block, ThoughtBlock, TurnEntry, UserEntry } from './grouping';
import { contextHint } from './context-hint';
import { noticeAction } from './notice';
import { resendTextOf } from './resend';
import { showThought, thinkingMs, thoughtLabel } from './thought';
import { showNotice } from './session-tools';
import { useWorkspace, useWorkspaceService } from './workspace';

/**
 * 成员名字：英文词各成一块、比列宽就在词尾省略。时间线里在头像右边、只占一行；
 * 并排卡片里词和词之间可换行、最多两行（chat.css 收）；全名在外层 title，读屏读的是完整文字。
 */
function SenderName({ name }: { readonly name: string }) {
  const parts = senderNameParts(name);
  return (
    <>
      {parts.map((part, index) =>
        part.word ? (
          <Fragment key={index}>
            {index > 0 && parts[index - 1]?.word === true ? <wbr /> : null}
            <span className="entry-name-word">{part.text}</span>
          </Fragment>
        ) : (
          <Fragment key={index}>{part.text}</Fragment>
        ),
      )}
    </>
  );
}

/** 超过 8 行，或者单行也超过 2000 字（整段没换行的巨文），就先收起来。 */
export function shouldFold(text: string): boolean {
  return text.length > 2000 || text.split('\n').length > 8;
}

/** S25：长消息收成 8 行，展开后才全露；纯文本和 Markdown 各给一层，样式只走令牌。 */
function Foldable({ text, markdown }: { readonly text: string; readonly markdown: boolean }) {
  const [open, setOpen] = useState(false);
  const long = shouldFold(text);
  return (
    <>
      <div
        className={
          'entry-text' + (markdown ? '' : ' is-plain') + (long && !open ? ' is-folded' : '')
        }
        data-kind="message"
      >
        {markdown ? <Markdown source={text} /> : text}
      </div>
      {long && (
        <button
          type="button"
          className="link-btn entry-fold"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? '收起' : '展开全文'}
        </button>
      )}
    </>
  );
}

/**
 * 一轮的思考并成一行（走查第 65 条）：还在想时是「思考中…」，想完收成「已思考 N 秒」；
 * 点开看这一轮每段思考的原文，段和段之间空一行。
 */
function Thought({ block }: { block: ThoughtBlock }) {
  const thought = useDisclosure<HTMLParagraphElement>(false);
  const now = useNow(block.active);
  const ms = thinkingMs(block.items, block.active, now);
  if (!showThought(ms, block.active)) {
    return null;
  }
  return (
    <div className="thought" data-kind="thought">
      <button
        type="button"
        className="thought-head"
        aria-expanded={thought.open}
        aria-busy={block.active}
        onClick={thought.toggle}
      >
        <Icon name="bulb" small />
        {thoughtLabel(ms, block.active)}
        <Icon name={thought.open ? 'chevronDown' : 'chevronRight'} small />
      </button>
      {thought.open && (
        <p ref={thought.ref} className="thought-text">
          {block.items
            .map((item) => item.text.trim())
            .filter((text) => text !== '')
            .join('\n\n')}
        </p>
      )}
    </div>
  );
}

/**
 * 消息下面那一行：时刻和操作图标平时藏着，鼠标移到这条消息上、或键盘移进来才出现（走查第 10 条）；
 * 位置一直占着，出现时下面的内容不跳。
 */
function EntryActions({
  at,
  copyText = '',
  children,
}: {
  readonly at: number;
  readonly copyText?: string;
  readonly children?: ReactNode;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return undefined;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <div className="entry-actions" data-kind="entry-actions">
      {copyText !== '' && (
        <button
          type="button"
          className="icon-btn entry-action"
          aria-label={(copied ? '已复制' : '复制这段回答') + `（${clock(at)}）`}
          title={copied ? '已复制' : '复制'}
          onClick={() => {
            void navigator.clipboard
              ?.writeText(copyText)
              .then(() => setCopied(true))
              .catch(() => undefined);
          }}
        >
          <Icon name={copied ? 'check' : 'copy'} small />
        </button>
      )}
      {children}
      <span className="entry-time">{clock(at)}</span>
    </div>
  );
}

/** 群插件没拿到成员给的摘要时补的那句（plugins/groups/timeline.mjs summaryOf），跟开头重复就不再接。 */
const COMPACTION_FALLBACK = '对话容量已压缩';

/** 对话容量满了的那一行：说成员把前面的内容缩成了摘要，不说「压缩」；成员给了摘要就接在后面。 */
function compactionText(summary: string): string {
  const head = '对话容量满了，前面的内容缩成了一段摘要';
  return summary === '' || summary === COMPACTION_FALLBACK ? head : `${head}：${summary}`;
}

const NO_ITEMS: readonly TimelineItem[] = [];

function Notice({ item }: { item: TimelineItem }) {
  const host = useHost();
  const ws = useWorkspaceService();
  const items = useWorkspace((data) => data.timelines[item.sessionId]?.items ?? NO_ITEMS);
  const body = item.role === 'compaction' ? compactionText(item.text.trim()) : item.text;
  // 挡活提示直达那个成员的上限或休息时段；成员出错带了设置位置的直达那一节。
  const action = noticeAction(item);
  // 成员没回话（出错、程序退出）：把它没回的那句原话再发一遍；发出后这一行的按钮灰掉，只记在界面里。
  const resend = resendTextOf(items, item);
  const [resent, setResent] = useState<'idle' | 'sending' | 'sent'>('idle');
  return (
    <div className="entry-notice" data-kind={item.role}>
      <span>{body}</span>
      {action === null ? null : (
        <button
          type="button"
          className="link-btn"
          onClick={() =>
            action.kind === 'usage'
              ? host.navigation.request('usage', {})
              : host.navigation.request('settings', { targetId: action.targetId })
          }
        >
          {action.label}
        </button>
      )}
      {resend === null ? null : (
        <button
          type="button"
          className="link-btn"
          data-kind="notice-resend"
          disabled={resent !== 'idle'}
          onClick={() => {
            setResent('sending');
            void ws
              .send(resend)
              .then((sent) => setResent(sent ? 'sent' : 'idle'))
              .catch(() => setResent('idle'));
          }}
        >
          {resent === 'sent' ? '已重发' : '重发这句'}
        </button>
      )}
    </div>
  );
}

/**
 * S28：换成员接手时新成员那一轮的第一块。写清接的是哪件活、上一位是谁；
 * 「看前情提要」就地展开成员收到的那段话（代码底、超 8 行先露 8 行），不另写摘要。
 */
function HandoffNotice({
  item,
  lookOf,
}: {
  readonly item: TimelineItem;
  readonly lookOf: (memberId: string) => MemberLook;
}) {
  const host = useHost();
  const detail = asDict(item.detail);
  const recap = text(detail['recap']) || item.text;
  const title = text(detail['taskTitle']);
  const previousId = text(detail['previousMemberId']);
  const previousSessionId = text(detail['previousSessionId']);
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const previous = previousId === '' ? '' : lookOf(previousId).label;
  const long = recap.split('\n').length > 8;
  return (
    <div className="entry-handoff" data-kind="handoff">
      <p className="entry-notice">
        {title === '' ? '接手上一件活' : `接手「${title}」`}
        {previous === '' ? '' : `，上一位是${previous}`}
      </p>
      <div className="entry-handoff-actions">
        {recap !== '' && (
          <button
            type="button"
            className="link-btn"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            看前情提要
          </button>
        )}
        {previousSessionId !== '' && (
          <button
            type="button"
            className="link-btn"
            onClick={() => host.navigation.request('session', { sessionId: previousSessionId })}
          >
            看上一位的记录
          </button>
        )}
      </div>
      {open && recap !== '' && (
        <>
          <div
            className={'entry-text entry-handoff-recap' + (long && !all ? ' is-folded' : '')}
            data-kind="handoff-recap"
          >
            {recap}
          </div>
          {long && (
            <button
              type="button"
              className="link-btn entry-fold"
              aria-expanded={all}
              onClick={() => setAll(!all)}
            >
              {all ? '收起' : '展开全文'}
            </button>
          )}
        </>
      )}
    </div>
  );
}

function planSteps(item: TimelineItem): string[] {
  const detail = asDict(item.detail);
  const raw = Array.isArray(detail['entries']) ? detail['entries'] : detail['plan'];
  return Array.isArray(raw)
    ? raw
        .map((step) => (typeof step === 'string' ? step : text(asDict(step)['text'])))
        .filter((step) => step !== '')
    : [];
}

function WorkBlock({
  block,
  live,
  look,
  onStop,
}: {
  block: Extract<Block, { kind: 'work' }>;
  live: boolean;
  look: MemberLook;
  onStop?: (() => void) | undefined;
}) {
  // 批了/拒了的收走；成员退出而撤回或失效的留在原处，让人看得到它被撤回了。
  const waiting = block.steps.filter((step) =>
    ['pending', 'expired', 'withdrawn'].includes(text(step.detail['approval'])),
  );
  return (
    <>
      <Slot name="timeline.work" props={{ block, live, memberLabel: look.label, onStop }} />
      {waiting.map((step) => (
        <Slot
          key={step.id}
          name="timeline.approval"
          props={{
            approvalId: text(step.detail['approvalId']),
            title: step.text,
            status: text(step.detail['approval']),
            expiredBy: text(step.detail['approvalExpiredBy']),
            kind: text(step.detail['kind']),
          }}
        />
      ))}
      {block.plan !== null && (
        <Slot
          name="timeline.plan"
          props={{
            taskId: text(asDict(block.plan.detail)['taskId']),
            memberLabel: look.label,
            steps: planSteps(block.plan),
            live,
          }}
        />
      )}
    </>
  );
}

/**
 * 应用以自己的名义说的话：左列写「风」，不用成员色，也不冒充管家。
 * 计划模式那句「计划交给你批了」带着计划卡编号：计划卡就贴在这句下面。
 */
export function AppRow({
  entry,
  lookOf,
}: {
  readonly entry: AppEntry;
  readonly lookOf?: (memberId: string) => MemberLook;
}) {
  const planCard = asDict(asDict(entry.item.detail)['planCard']);
  const planId = text(planCard['id']);
  return (
    <article className="entry is-app" data-entry="app" aria-label="风说的话">
      <div className="entry-side">
        <b>风</b>
        <span>{clock(entry.at)}</span>
      </div>
      <div className="entry-body">
        <p className="entry-text is-plain" data-kind="app">
          {entry.item.text}
        </p>
        {entry.item.id.startsWith('app-health-') && <AppHealthCard />}
        {planId !== '' && (
          <Slot
            name="timeline.plan"
            props={{
              taskId: entry.item.sessionId,
              planId,
              memberLabel: lookOf?.(text(planCard['memberId'])).label ?? '',
              steps: [],
              live: true,
            }}
          />
        )}
      </div>
    </article>
  );
}

/**
 * 第一次打开时贴在应用那句话下面的体检卡：跟设置页「体检」同一份结果，查完一行填一行。
 * 查完没有要人管的，收成一行「检查过了」，点开才看明细（挑刺第二轮第 8 条：整张卡占掉大半屏）。
 */
function AppHealthCard() {
  const { state, recheck, askButler } = useHealthCard();
  const [open, setOpen] = useState(false);
  const report = state.report;
  const quiet =
    state.phase === 'ready' &&
    report?.rows.every((row) => row.status !== '有问题' || onlyNotInstalled(row)) === true;
  if (quiet && report !== null && !open) {
    return (
      <div className="app-health-card is-folded" data-kind="health">
        <span className="app-health-line">
          <Icon name="circleCheck" small />
          {summaryLine(report)}
        </span>
        <button type="button" className="link-btn" onClick={() => setOpen(true)}>
          看检查明细
        </button>
      </div>
    );
  }
  return (
    <div className="app-health-card" data-kind="health">
      <HealthCard state={state} onRecheck={recheck} onAskButler={askButler} />
    </div>
  );
}

/** 成员的一轮：回复、思考、执行条（含等你批准的签条）、配置和压缩提示，末尾一行用量。 */
export function TurnRow({
  entry,
  live,
  look,
  lookOf,
  onStop,
}: {
  entry: TurnEntry;
  live: boolean;
  look: MemberLook;
  lookOf: (memberId: string) => MemberLook;
  onStop?: (() => void) | undefined;
}) {
  const usage = entry.usage === null ? null : asDict(entry.usage.detail);
  const hint = usage === null ? null : contextHint(count(usage['used']), count(usage['size']));
  return (
    <article className="entry" data-entry="turn" aria-label={`${look.label}的回复`}>
      <div className="entry-side">
        {look.icon !== '' ? (
          <img className="entry-avatar" src={look.icon} alt="" />
        ) : (
          // 没有官方图标的成员也带头像：名字头一个字放进小方块，颜色跟名字一样（规范：成员回复靠左带头像和名字）。
          <span className="entry-avatar is-letter" style={{ color: look.color }} aria-hidden="true">
            {Array.from(shortName(look.label))[0] ?? '?'}
          </span>
        )}
        {/* 头像右边只放名字，普通文字、不加框不上色，不像第二个头像（走查第 1 条）；时刻挪到消息下面那行。 */}
        <span className="entry-head">
          <span className="entry-name" title={look.label}>
            <SenderName name={shortName(look.label)} />
          </span>
        </span>
      </div>
      <div className="entry-body">
        {entry.blocks.map((block) => {
          if (block.kind === 'work') {
            return (
              <WorkBlock key={block.key} block={block} live={live} look={look} onStop={onStop} />
            );
          }
          if (block.kind === 'thought') {
            return <Thought key={block.item.id} block={block} />;
          }
          if (block.kind === 'notice') {
            return <Notice key={block.item.id} item={block.item} />;
          }
          if (block.kind === 'handoff') {
            return <HandoffNotice key={block.item.id} item={block.item} lookOf={lookOf} />;
          }
          // 回答正文标上是谁说的：划选其中一段时浮出「添加到会话」「回复」（SelectionMenu）。
          return (
            <div
              key={block.item.id}
              aria-busy={block.item.streaming}
              data-quote-source={look.label}
            >
              <Foldable text={block.item.text} markdown />
            </div>
          );
        })}
        {hint !== null && (
          <p className="entry-usage" data-kind="usage" role="note">
            {hint}
          </p>
        )}
        <EntryActions at={entry.at} copyText={live ? '' : answerText(entry)} />
      </div>
    </article>
  );
}

/** 复制拿这一轮成员说的话，段和段之间空一行；执行条、思考、提示不算回答。 */
export function answerText(entry: Pick<TurnEntry, 'blocks'>): string {
  return entry.blocks
    .flatMap((block) => (block.kind === 'text' ? [block.item.text.trim()] : []))
    .filter((text) => text !== '')
    .join('\n\n');
}

/** 一问多答：同一句话的几位成员各答一轮，并排成卡片；窄了自动折到下一排。 */
export function AskRow({
  entry,
  liveKeys,
  lookOf,
  onStop,
}: {
  entry: AskEntry;
  liveKeys: ReadonlySet<string>;
  lookOf: (memberId: string) => MemberLook;
  onStop?: (() => void) | undefined;
}) {
  return (
    <section
      className="entry-ask"
      data-entry="ask"
      aria-label={`${entry.turns.length} 位成员的回答`}
    >
      <p className="entry-ask-title">{entry.turns.length} 位成员的回答</p>
      {entry.turns.map((turn) => (
        <TurnRow
          key={turn.key}
          entry={turn}
          live={liveKeys.has(turn.key)}
          look={lookOf(turn.memberId)}
          lookOf={lookOf}
          onStop={onStop}
        />
      ))}
    </section>
  );
}

/** 改了重发的那句话开头带「改自 14:26 那句：」，成员看得懂；界面上拆成正文下面一行小字（规格 01 第 85 行）。 */
const EDITED = /^改自 (\d{1,2}:\d{2}) 那句：/u;

/**
 * 「回到这句之前」收起的一段折成的那一行（规格 01 第 84 行）：收着时说几点起收了几条，
 * 展开后说下面这几条成员不再记得；退文件的结果由执行条插件挂在上面。
 */
export function FoldRow({
  messageId,
  at,
  count: rowCount,
  open,
  onToggle,
}: {
  messageId: string;
  at: number;
  count: number;
  open: boolean;
  onToggle: () => void;
}) {
  const n = String(rowCount);
  return (
    <div className="entry-fold" data-kind="rewound-fold">
      <Slot name="timeline.rewound-notice" props={{ messageId }} />
      <p className="entry-notice" data-kind="rewound">
        {open ? `以下 ${n} 条，成员不再记得` : `${clock(at)} 起的 ${n} 条已收起`}
        <button type="button" className="link-btn" aria-expanded={open} onClick={onToggle}>
          {open ? '收起' : '展开看'}
        </button>
      </p>
    </div>
  );
}

/** 你说的一句话；发给谁写在下面一行，拒绝理由标明是哪一步的；附件挂在正文下面，点得开。 */
export function UserRow({
  entry,
  lookOf,
  rewound,
  laterCount,
  running,
  onStop,
}: {
  entry: UserEntry;
  lookOf: (memberId: string) => MemberLook;
  /** 已经收起、展开来看的：只读，不再出还原、重发这些按钮。 */
  rewound: boolean;
  laterCount: number;
  running: boolean;
  onStop: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const { body: said, files } = splitAttachments(entry.item.text);
  const edited = EDITED.exec(said);
  const body = edited === null ? said : said.slice(edited[0].length);
  const [draft, setDraft] = useState(body);
  const ws = useWorkspaceService();
  const detail = entry.item.detail;
  // 空稿等于不改了；附件原样跟着重发
  const resend = (): void => {
    setEditing(false);
    if (draft.trim() === '') {
      return;
    }
    void ws.send(withAttachments('改自 ' + clock(entry.at) + ' 那句：' + draft, files));
  };
  const toIds = list(detail['to']).filter((id): id is string => typeof id === 'string');
  const to = toIds.map((id) => lookOf(id).label);
  const replyTo = text(asDict(detail['replyTo'])['title']);
  // 群里只有一个成员时「发给谁」不用说（挑刺第二轮第 21 条）；有好几个、或点名了别人才写
  const memberCount = useWorkspace((data) => {
    const session = data.sessions.find((item) => item.id === entry.item.sessionId);
    return data.groups.find((group) => group.id === session?.groupId)?.members.length ?? 0;
  });
  // 模式替你发的（目标自动接着发、计划替你回）：标出是哪个模式，不当成你亲手说的，也不给改这句、重发。
  const auto = autoSentBy(detail);
  return (
    <article
      className={auto === null ? 'entry is-user' : 'entry is-user is-auto'}
      data-entry={auto === null ? 'user' : 'auto'}
      aria-label={auto === null ? '你说的话' : AUTO_SENT_LABELS[auto]}
    >
      {/* 自己的话靠右已经看得出是自己说的，不再标「你」（走查第 9 条）；时刻和操作在气泡下面那行。 */}
      <div className="entry-body">
        {auto !== null && (
          <p className="entry-auto" data-kind={`auto-${auto}`}>
            <Icon name={AUTO_SENT_ICONS[auto]} small />
            {AUTO_SENT_LABELS[auto]}
          </p>
        )}
        {replyTo !== '' && <p className="entry-meta">没批准「{replyTo}」的理由</p>}
        {editing ? (
          <div className="user-edit" data-kind="user-edit">
            <textarea
              className="field-input"
              aria-label="改这句"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  // 只撤这次修改：标记这次 Esc 用掉了，别的层不跟着关
                  event.preventDefault();
                  setEditing(false);
                } else if (
                  event.key === 'Enter' &&
                  !event.shiftKey &&
                  !event.nativeEvent.isComposing
                ) {
                  // 回车重发，Shift+回车换行
                  event.preventDefault();
                  resend();
                }
              }}
            />
            <div className="user-edit-actions">
              <button type="button" className="btn" onClick={resend}>
                重发
              </button>
              <button type="button" className="link-btn" onClick={() => setEditing(false)}>
                不改了
              </button>
            </div>
          </div>
        ) : (
          <>
            {body !== '' && <Foldable text={body} markdown={false} />}
            {files.length > 0 && (
              <p className="attachment-chips is-sent" aria-label="附件">
                {files.map((file, index) => (
                  <PathLink
                    key={file.path + String(index)}
                    path={file.path}
                    className="attachment-chip"
                  >
                    <Icon name="file" small />
                    <span className="attachment-name">{file.name}</span>
                  </PathLink>
                ))}
              </p>
            )}
          </>
        )}
        {edited !== null && <p className="entry-meta">改自 {edited[1]} 那句</p>}
        {to.length > 0 && memberCount !== 1 && <p className="entry-meta">发给 {to.join('、')}</p>}
        <EntryActions at={entry.at}>
          {!rewound && auto === null && (
            <Slot
              name="timeline.user-actions"
              props={{
                userId: entry.item.id,
                sessionId: entry.item.sessionId,
                memberId: toIds[0] ?? '',
                at: entry.at,
                laterCount,
                running,
                onStop,
                onEdit: () => {
                  setDraft(body);
                  setEditing(true);
                },
                onFork: () => {
                  ws.fork(entry.item.sessionId, entry.item.id).catch((error: unknown) => {
                    showNotice('error', `没能从这句分出新对话：${messageOf(error)}。再点一次试试`);
                  });
                },
              }}
            />
          )}
        </EntryActions>
      </div>
    </article>
  );
}
