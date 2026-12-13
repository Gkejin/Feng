import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  CHAT_COMPOSER,
  getSettings,
  knowledgeCommand,
  knowledgePassagesCommand,
  requestMemoryDraft,
  useHost,
  useService,
} from '@host';
import {
  askStatusLine,
  chatModelOn,
  MODEL_SERVICES_TARGET,
  searchModeOf,
  type SemanticStatus,
  EMBEDDING_MODEL_TARGET,
} from './ask-status';
import {
  activeExclusions,
  EMPTY_STEPS,
  exitsAllowed,
  KEEP_ONE,
  keptPassages,
  passageKey,
  toggleExcluded,
} from './ask-exclude';
import { ASK_LIMIT, canFindMore, nextLimit, resultHead } from './ask-paging';
import { knowledgeFailure } from './knowledge-failure';
import {
  ANSWER_NEEDS_MODEL,
  answerFailureText,
  answerPayload,
  answerReplyFrom,
  AskAnswer,
  type AnswerSource,
} from './AskAnswer';
import {
  announceButlerFilled,
  askBelongsTo,
  clearLastAsk,
  lastAsk,
  rememberAsk,
  useLastAsk,
  type LastAsk,
} from './session';

/** 资料库的问答：本机按问题找出最相关的几段原文，再交给风按这几段回答。 */

/** 「存进记忆」没人接：记忆管理插件关着。插件开关在左栏的「插件中心」。 */
export const MEMORY_OFF =
  '没能存进记忆：「记忆管理」插件关着。到左栏的「插件中心」打开它，再点一次';

/** 外壳接「打开插件中心」的窗口事件（和「这次没打开插件」卡上那颗按钮同一个）。 */
const OPEN_PLUGIN_CENTER_EVENT = 'feng-open-plugin-center';

/** 「去插件中心」：打开左栏的插件中心整页。 */
export function openPluginCenter(): void {
  window.dispatchEvent(new CustomEvent(OPEN_PLUGIN_CENTER_EVENT));
}

export interface Passage {
  readonly path: string;
  readonly title: string;
  readonly heading: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly text: string;
  readonly score: number;
  readonly matched: readonly string[];
}

type FileAction = 'open' | 'reveal';

/**
 * 回包里的段落按外部数据收：缺字段、类型不对的按空值补齐，matched 缺了或是 null 当空数组；
 * 不是对象的那段丢掉。一段坏了只影响这一段，不让整个面板画不出来。
 */
export function passagesFrom(raw: unknown): Passage[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item: unknown) => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) return [];
    const record = item as Record<string, unknown>;
    const text = (key: string): string => (typeof record[key] === 'string' ? record[key] : '');
    const number = (key: string): number => {
      const value = record[key];
      return typeof value === 'number' && Number.isFinite(value) ? value : 0;
    };
    const matched = Array.isArray(record['matched'])
      ? record['matched'].filter((term): term is string => typeof term === 'string')
      : [];
    return [
      {
        path: text('path'),
        title: text('title'),
        heading: text('heading'),
        startLine: number('startLine'),
        endLine: number('endLine'),
        text: text('text'),
        score: number('score'),
        matched,
      },
    ];
  });
}

// 按意思找的状态和那句话挪到 ask-status.ts，这里接着转出，原来从这里引的不用改。
export { semanticNote, type SemanticStatus } from './ask-status';

/**
 * 这次找是不是「再多找」：同一个文件夹里同一个问句又找一次。是的话已标的「不用这段」带过去，
 * 失败也不清掉已经找到的那几段。
 */
export function isFindMore(last: LastAsk | null, text: string, directory: string): boolean {
  return last !== null && text === last.question && (last.directory ?? directory) === directory;
}

/**
 * 回包回来时文件夹还是发请求时那个才收：等的时候在设置页签换了文件夹，旧文件夹晚回的这份丢掉，
 * 列表和提示都不动（同 stillShowing 的意思）。
 */
export function sameFolder(requested: string, current: string): boolean {
  return requested === current;
}

/** 正文截到 limit 字：截了就补「…」，cut 说截没截，截了的给「展开全文」。 */
export function clipText(
  text: string,
  limit: number,
): { readonly shown: string; readonly cut: boolean } {
  const chars = Array.from(text);
  if (chars.length <= limit) return { shown: text, cut: false };
  return { shown: chars.slice(0, limit).join('').trimEnd() + '…', cut: true };
}

/** 截断的正文：默认露 limit 字加「…」，点「展开全文」露整段，再点收起。 */
export function ClippedText({ text, limit }: { readonly text: string; readonly limit: number }) {
  const [open, setOpen] = useState(false);
  const { shown, cut } = clipText(text, limit);
  return (
    <p className="knowledge-excerpt">
      {open ? text : shown}
      {cut ? (
        <>
          {' '}
          <button
            className="link-btn"
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
          >
            {open ? '收起' : '展开全文'}
          </button>
        </>
      ) : null}
    </p>
  );
}

/** 每段下面那行灰字：字面找到的写命中的关键词，没有关键词的是按意思找到的。 */
export function passageMetaText(passage: Passage): string {
  return passage.matched.length > 0 ? `包含关键词：${passage.matched.join('、')}` : '按意思找到的';
}

/** 一段的出处写法：笔记标题、小标题、行号，回答里每句都按这个标。 */
export function passageSource(passage: Passage): string {
  const title = passage.title.trim();
  const heading = passage.heading.trim();
  // 标题和小标题一样只写一次；两个都空拿文件名兜底，不拼出孤零零的圆点。
  const names = [title, heading === title ? '' : heading].filter((part) => part !== '');
  if (names.length === 0) names.push(fileNameOf(passage.path));
  const lines =
    passage.startLine <= 0
      ? ''
      : passage.endLine <= passage.startLine
        ? `第 ${passage.startLine} 行`
        : `第 ${passage.startLine}–${passage.endLine} 行`;
  return [...names, lines].filter((part) => part !== '').join(' · ');
}

/** 路径里最后那段文件名，去掉 .md。 */
function fileNameOf(path: string): string {
  const name =
    path
      .split(/[\\/]/u)
      .filter((part) => part !== '')
      .at(-1) ?? path;
  return name.replace(/\.md$/iu, '') || '没有标题的笔记';
}

/** 几段原文带序号和出处，交给风和存进记忆都用这一份。 */
function passageBlocks(passages: readonly Passage[]): readonly string[] {
  return passages.map(
    (passage, index) =>
      `【${index + 1}】${passageSource(passage)}\n文件：${passage.path}\n${passage.text}`,
  );
}

/** 交给风的那段话：问题、要求、几段原文带出处；风只按这几段答，答不了就直说。 */
export function butlerPrompt(question: string, passages: readonly Passage[]): string {
  return [
    `请只根据下面几段原文回答：${question}`,
    '每句后面用【序号】标出处；原文里没有的就直说没找到，不要补充原文以外的内容。',
    '',
    ...passageBlocks(passages),
  ].join('\n');
}

export function KnowledgeAsk({
  directory,
  onFileAction,
  onNavigate,
  onRescan,
  onChangeFolder,
}: {
  readonly directory: string;
  readonly onFileAction: (path: string, action: FileAction, done: string) => Promise<void>;
  /** 跳到和风的对话后关掉资料库，免得对话框挡住输入框。 */
  readonly onNavigate?: () => void;
  /** 找不到时「去「全部资料」」：切到全部资料页去点刷新。 */
  readonly onRescan?: () => void;
  /** 找不到时「换一个文件夹」：走全部资料页现有的换文件夹那一步。 */
  readonly onChangeFolder?: () => void;
}) {
  const host = useHost();
  const composer = useService(CHAT_COMPOSER);
  // 进页就问一次现在按什么方式找（只查状态，不读资料、不调模型）；问不到就不出那一行，真搜时回包里还会带。
  const [pageStatus, setPageStatus] = useState<SemanticStatus | null>(null);
  useEffect(() => {
    if (directory === '') return undefined;
    let alive = true;
    knowledgePassagesCommand({ directory, question: '', statusOnly: true }).then(
      (found) => {
        if (alive) setPageStatus(found.semantic);
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [directory]);
  // 设置里接没接资料库主力模型：那一行据此写「命中少时补词、重排」或「没接」；读不到就不提。
  const [chatOn, setChatOn] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    getSettings().then(
      ({ values }) => {
        if (alive) setChatOn(chatModelOn(values));
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, []);
  // 上一次问的存在插件会话里：跳去风、记忆再回来，问句和结果原样摆回。
  const last = useLastAsk();
  const [question, setQuestion] = useState(() => lastAsk()?.question ?? '');
  // 是不是重开时摆回来的那一次：是就在头上写「上次问的」，这次页里再问一次就不写了。
  const [restored, setRestored] = useState(() => lastAsk() !== null);
  const asked = last?.question ?? '';
  // 记下的上一次也可能是旧版本存的：读出来再按外部数据收一遍。
  const passages = useMemo(
    () => (last === null || last === undefined ? null : passagesFrom(last.passages)),
    [last],
  );
  const semantic = last?.semantic ?? null;
  const limit = last?.limit ?? ASK_LIMIT;
  // 「不用这段」只算这一次结果：记的是哪一次，结果换了（重新问、清空）就不算数。
  const [marked, setMarked] = useState<{
    readonly ask: typeof last;
    readonly keys: ReadonlySet<string>;
  }>({ ask: null, keys: new Set() });
  const excluded = activeExclusions(marked, last);
  const kept = passages === null ? [] : keptPassages(passages, excluded);
  const canExit = passages !== null && exitsAllowed(passages, excluded);
  const toggle = (key: string): void =>
    setMarked({ ask: last, keys: toggleExcluded(excluded, key) });
  const [busy, setBusy] = useState(false);
  // 直接回答：答案跟着这次结果走（结果换了就不显示），记下送去的是哪几段，【n】按它对回去。
  const [answer, setAnswer] = useState<{
    readonly ask: typeof last;
    readonly keys: readonly string[];
    readonly text: string;
  } | null>(null);
  // 正在答的那一次的编号；点「取消」或结果换了就不再等，晚回的丢掉。
  // 每段的两个按钮同名，读屏说明指向那段的出处；回答块、提示行的 id 也从它派生。
  const passageId = useId();
  const answering = useRef(0);
  // 答到了或没答成：按钮在底下、回答在上面，滚到看得见的地方并把焦点挪过去。seq 每次加一，同一处也再挪一次。
  const [revealAt, setRevealAt] = useState<{
    readonly target: 'answer' | 'message';
    readonly seq: number;
  } | null>(null);
  useEffect(() => {
    if (revealAt === null) return;
    const node = document.getElementById(
      revealAt.target === 'answer' ? `${passageId}-answer` : `${passageId}-message`,
    );
    node?.scrollIntoView({ block: 'nearest' });
    node?.focus();
  }, [revealAt, passageId]);
  const reveal = (target: 'answer' | 'message'): void =>
    setRevealAt((current) => ({ target, seq: (current?.seq ?? 0) + 1 }));
  const [answerBusy, setAnswerBusy] = useState(false);
  const shownAnswer = answer !== null && answer.ask === last ? answer : null;
  // 结果换了（重新问、再多找、清空、换文件夹）：正在答的那次不再等。
  useEffect(() => {
    answering.current += 1;
    setAnswerBusy(false);
  }, [last]);
  const canAnswer = canExit && chatOn !== false;
  const [message, setMessage] = useState('');
  const noFolder = directory === '';
  // 换了资料文件夹：旧结果已由外面清掉；框里有问题就按新文件夹重找一次。问句和 find 取这一刻的。
  const latest = useRef<{ question: string; find: (text: string, cap: number) => Promise<void> }>({
    question,
    find: () => Promise.resolve(),
  });
  useEffect(() => {
    latest.current = { question, find };
  });
  const shownFolder = useRef(directory);
  useEffect(() => {
    const previous = shownFolder.current;
    shownFolder.current = directory;
    if (previous === directory) return;
    // 旧文件夹那次还在找的，按钮先放开；它晚回来的那份会被丢掉。
    setBusy(false);
    if (directory === '') return;
    const current = lastAsk();
    if (current !== null && askBelongsTo(current, directory, previous)) return;
    const text = latest.current.question.trim();
    if (text !== '') void latest.current.find(text, ASK_LIMIT);
  }, [directory]);
  // 搜索框下常驻那一行：搜过就照这次回包写，没搜过照进页问到的写。
  const statusLine =
    passages !== null
      ? askStatusLine(semantic, true, chatOn)
      : askStatusLine(noFolder ? null : pageStatus, false, chatOn);
  // 去设置要先关掉资料库：它是对话框，盖在设置页上面。
  const openModelServices = (): void => {
    onNavigate?.();
    host.navigation.request('settings', { targetId: MODEL_SERVICES_TARGET.targetId });
  };
  const openEmbeddingModel = (): void => {
    onNavigate?.();
    host.navigation.request('settings', { targetId: EMBEDDING_MODEL_TARGET.targetId });
  };

  async function find(text: string, nextCap: number): Promise<void> {
    if (text === '' || directory === '') return;
    // 同一个问句再多找：已标的「不用这段」带到新结果上；失败了也不丢已经找到的那几段。
    const more = isFindMore(last, text, directory);
    setBusy(true);
    setMessage('');
    try {
      const found = await knowledgePassagesCommand({
        directory,
        question: text,
        limit: nextCap,
      });
      // 等的时候换了文件夹：旧文件夹晚回的这份丢掉，新文件夹那边会自己重找。
      if (!sameFolder(directory, shownFolder.current)) return;
      // 这次实际走了哪几路跟着按意思找的状态一起存，跳走再回来那一行照样写得出。
      const mode = searchModeOf(found);
      const next = {
        directory,
        question: text,
        passages: passagesFrom(found.passages),
        semantic: mode === undefined ? found.semantic : { ...found.semantic, mode },
        limit: nextCap,
      };
      rememberAsk(next);
      if (more) setMarked({ ask: next, keys: excluded });
      setRestored(false);
    } catch (error: unknown) {
      if (!sameFolder(directory, shownFolder.current)) return;
      if (more) {
        setMessage(
          knowledgeFailure(
            '没能再多找几段',
            error,
            '已经找到的几段还在，过一会儿再点一次「再多找 5 段」',
            '这次没等到，已经找到的几段还在，稍后再点一次「再多找 5 段」',
          ),
        );
        return;
      }
      clearLastAsk();
      setRestored(false);
      setMessage(
        knowledgeFailure(
          '没能找原文',
          error,
          '资料可能还没扫过：先到「全部资料」点「刷新资料」，再回来点「找原文」',
          '这次没等到，稍后再点一次「找原文」',
        ),
      );
    } finally {
      if (sameFolder(directory, shownFolder.current)) setBusy(false);
    }
  }

  async function search(event: FormEvent): Promise<void> {
    event.preventDefault();
    await find(question.trim(), ASK_LIMIT);
  }

  const clearAsk = (): void => {
    clearLastAsk();
    setQuestion('');
    setRestored(false);
    setMessage('');
  };

  async function answerDirectly(): Promise<void> {
    if (!canAnswer || answerBusy) return;
    const sources: AnswerSource[] = kept.map((passage) => ({
      key: passageKey(passage),
      text: passage.text,
    }));
    const ticket = answering.current + 1;
    answering.current = ticket;
    const forAsk = last;
    setAnswerBusy(true);
    setMessage('');
    try {
      const reply = answerReplyFrom(
        await knowledgeCommand({ ...answerPayload(asked, sources), directory }),
      );
      if (answering.current !== ticket) return;
      if (reply.ok) {
        setAnswer({ ask: forAsk, keys: sources.map((source) => source.key), text: reply.answer });
        reveal('answer');
      } else {
        // 没答成只报原因，已经找到的原文、上一次的回答都不动。
        setMessage(answerFailureText(reply.reason));
        reveal('message');
      }
    } catch (error: unknown) {
      if (answering.current !== ticket) return;
      setMessage(
        knowledgeFailure(
          '没能直接回答',
          error,
          '下面找到的原文还在，稍后再点一次「直接回答」，或点「交给风回答」',
          '这次没等到回答，下面找到的原文还在，稍后再点一次「直接回答」',
        ),
      );
      reveal('message');
    } finally {
      if (answering.current === ticket) setAnswerBusy(false);
    }
  }

  // 取消：不再等这一次，晚回的丢掉；后台那次请求不会中途停，回来也不显示。
  const cancelAnswer = (): void => {
    answering.current += 1;
    setAnswerBusy(false);
  };

  // 点回答里的【n】：跳到送去的第 n 段，焦点落在那段上。
  const jumpTo = (index: number): void => {
    const key = shownAnswer?.keys[index - 1];
    if (key === undefined) return;
    const row = document.getElementById(`${passageId}-row-${key}`);
    row?.scrollIntoView({ block: 'center' });
    row?.focus();
  };

  const askButler = (): void => {
    if (kept.length === 0) return;
    if (composer?.askButler(butlerPrompt(asked, kept)) === true) {
      onNavigate?.();
      announceButlerFilled();
      return;
    }
    setMessage(
      '还没有能交给风的对话：先新建一个有「风」的帮手小组，或在有「风」的小组里新建一条对话，再来点这里',
    );
  };

  // 记忆管理接住了就关掉资料库，让出记忆页：这几段已经填进一条新便签，确认后点「保存」。
  const remember = (): void => {
    if (kept.length === 0) return;
    if (requestMemoryDraft(passageBlocks(kept).join('\n\n').slice(0, 4000), asked.slice(0, 24))) {
      onNavigate?.();
      return;
    }
    setMessage(MEMORY_OFF);
  };

  const copyTask = async (): Promise<void> => {
    if (kept.length === 0) return;
    try {
      await navigator.clipboard.writeText(`# ${asked}\n\n${butlerPrompt(asked, kept)}`);
      setMessage('已复制，可以粘贴到任何对话里');
    } catch {
      setMessage('没能复制：剪贴板暂时用不了。手动选中原文复制');
    }
  };

  return (
    <div className="knowledge-ask">
      <form className="knowledge-actions" onSubmit={(event) => void search(event)}>
        <input
          className="settings-control"
          aria-label="在资料库里提问"
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          placeholder="想查什么，直接问"
        />
        <button className="ctl" type="submit" disabled={busy || noFolder || question.trim() === ''}>
          {busy ? '正在找…' : '找原文'}
        </button>
      </form>
      {noFolder ? <p className="knowledge-empty">先在上面选一个放资料的文件夹</p> : null}
      <p className="knowledge-hint">
        先找出最相关的几段原文，再交给风按这几段回答；原文一个字都不改。
      </p>
      {restored && last !== null ? (
        <p className="knowledge-hint" data-testid="knowledge-last-ask">
          上次问的：{last.question}{' '}
          <button className="link-btn" type="button" onClick={clearAsk}>
            清空
          </button>
        </p>
      ) : null}
      {statusLine === null ? null : (
        <p className="knowledge-hint" data-testid="knowledge-semantic-note">
          {statusLine.text}
          {statusLine.toSettings ? (
            <>
              {' '}
              <button className="link-btn" type="button" onClick={openModelServices}>
                {MODEL_SERVICES_TARGET.label}
              </button>
            </>
          ) : null}
          {statusLine.toEmbedding === true ? (
            <>
              {' '}
              <button className="link-btn" type="button" onClick={openEmbeddingModel}>
                {EMBEDDING_MODEL_TARGET.label}
              </button>
            </>
          ) : null}
        </p>
      )}
      {passages === null ? null : passages.length === 0 ? (
        <div className="knowledge-hint" data-testid="knowledge-empty-steps">
          <p>没找到相关的段落。可以试试：</p>
          <ul>
            <li>{EMPTY_STEPS.rephrase}</li>
            <li>
              {EMPTY_STEPS.rescan}
              {onRescan === undefined ? null : (
                <>
                  {' '}
                  <button className="link-btn" type="button" onClick={onRescan}>
                    去「全部资料」
                  </button>
                </>
              )}
            </li>
            <li>
              {EMPTY_STEPS.refolder}
              {onChangeFolder === undefined ? null : (
                <>
                  {' '}
                  <button className="link-btn" type="button" onClick={onChangeFolder}>
                    换一个文件夹
                  </button>
                </>
              )}
            </li>
          </ul>
        </div>
      ) : (
        <>
          {shownAnswer === null ? null : (
            <AskAnswer
              id={`${passageId}-answer`}
              answer={shownAnswer.text}
              count={shownAnswer.keys.length}
              onJump={jumpTo}
            />
          )}
          <p className="knowledge-hint" data-testid="knowledge-result-head">
            {resultHead(passages.length, limit)}
          </p>
          <ol className="knowledge-passages" aria-label="找到的原文">
            {passages.map((passage, index) => {
              const sourceId = `${passageId}-${index}`;
              const key = passageKey(passage);
              if (excluded.has(key)) {
                // 不用的这段收成一行灰字：不交给风、不存进记忆，点「撤销」放回来。
                return (
                  <li key={key} data-excluded="true">
                    <span className="knowledge-passage-meta" id={sourceId}>
                      {passageSource(passage)}
                    </span>
                    <span className="knowledge-passage-meta">
                      不用这段 ·{' '}
                      <button
                        className="link-btn"
                        type="button"
                        aria-describedby={sourceId}
                        onClick={() => toggle(key)}
                      >
                        撤销
                      </button>
                    </span>
                  </li>
                );
              }
              return (
                <li key={key} id={`${passageId}-row-${key}`} tabIndex={-1}>
                  <strong id={sourceId}>{passageSource(passage)}</strong>
                  <span className="knowledge-passage-meta">{passageMetaText(passage)}</span>
                  <ClippedText text={passage.text} limit={240} />
                  <div className="knowledge-actions">
                    <button
                      className="ctl"
                      type="button"
                      aria-describedby={sourceId}
                      onClick={() =>
                        void onFileAction(passage.path, 'open', `已打开「${passage.title}」`)
                      }
                    >
                      打开原文
                    </button>
                    <button
                      className="ctl"
                      type="button"
                      aria-describedby={sourceId}
                      onClick={() => void onFileAction(passage.path, 'reveal', '已在文件夹中显示')}
                    >
                      在文件夹中显示
                    </button>
                    <button
                      className="ctl"
                      type="button"
                      aria-describedby={sourceId}
                      onClick={() => toggle(key)}
                    >
                      不用这段
                    </button>
                  </div>
                </li>
              );
            })}
          </ol>
          {canFindMore(passages.length, limit) ? (
            <button
              className="link-btn"
              type="button"
              data-testid="knowledge-find-more"
              disabled={busy}
              onClick={() => void find(asked, nextLimit(limit))}
            >
              {busy ? '正在找…' : '再多找 5 段'}
            </button>
          ) : null}
          {/* 主操作只留「直接回答」：不跳走、不用手点发送就看到带出处的回答；交给风回答是想接着聊时用。 */}
          <div className="knowledge-actions">
            {answerBusy ? (
              <>
                <button className="btn btn-primary" type="button" disabled aria-busy="true">
                  正在回答…
                </button>
                <button className="ctl" type="button" onClick={cancelAnswer}>
                  取消
                </button>
              </>
            ) : (
              <button
                className="btn btn-primary"
                type="button"
                disabled={!canAnswer}
                aria-describedby={chatOn === false ? `${passageId}-answer-why` : undefined}
                onClick={() => void answerDirectly()}
              >
                直接回答
              </button>
            )}
            <button className="ctl" type="button" disabled={!canExit} onClick={askButler}>
              交给风回答
            </button>
            <button className="ctl" type="button" disabled={!canExit} onClick={remember}>
              存进记忆
            </button>
            <button
              className="ctl"
              type="button"
              disabled={!canExit}
              onClick={() => void copyTask()}
            >
              复制原文和出处
            </button>
            {canExit ? null : <span className="knowledge-passage-meta">{KEEP_ONE}</span>}
          </div>
          {chatOn === false ? (
            <p className="knowledge-hint" id={`${passageId}-answer-why`}>
              {ANSWER_NEEDS_MODEL}{' '}
              <button className="link-btn" type="button" onClick={openModelServices}>
                去设置
              </button>
            </p>
          ) : null}
        </>
      )}
      {message !== '' ? (
        <p className="knowledge-notice" role="status" id={`${passageId}-message`} tabIndex={-1}>
          {message}
          {message === MEMORY_OFF ? (
            <>
              {' '}
              <button
                className="link-btn"
                type="button"
                onClick={() => {
                  onNavigate?.();
                  openPluginCenter();
                }}
              >
                去插件中心
              </button>
            </>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}
