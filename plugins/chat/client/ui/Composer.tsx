import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
} from 'react';
import {
  attachmentKind,
  attachmentsOf,
  CHAT_COMPOSER,
  createStore,
  draftKeyOf,
  EMPTY_CHAT_COMPOSER,
  fileSizeText,
  folderAttachment,
  Icon,
  messageOf,
  onChatDefaultTarget,
  onRuleEnabled,
  pastedAttachments,
  pickFolder,
  Popover,
  transferItems,
  useHost,
  usePortableState,
  useService,
  useStore,
  withAttachments,
  type Attachment,
  type AttachmentKind,
  type ChatComposerData,
  type ComposerDraft,
  type GroupView,
  type MemberLook,
  type SessionView,
} from '@host';
import { composerValue, DRAFT_SAVE_DELAY_MS, failedSendPlacement } from './composer-draft';
import { CHAT_MODE_LABELS, chooseMode, scopeOf } from './composer-scope';
import { GoalProgress } from './GoalProgress';
import { useMentionPicker } from './MentionList';
import { MENTION_ALL, mentionToken } from './mention-token';
import { ModeSwitch } from './ModeSwitch';
import { PermissionTierPicker } from './PermissionTierPicker';
import { QueueBar } from './QueueBar';
import { quoteExcerpt, splitQuotes, withQuotes, type Quote } from './quote';
import {
  pendingAttachments,
  pendingQuotes,
  quoteBus,
  takeAttachments,
  takeQuotes,
} from './quote-bus';
import { useScopeSettings } from './scope-settings';
import { fetchSessionMarkdown, sessionQuote } from './session-quote';
import { useSlashPicker } from './SlashPicker';
import { addresseeOf, useMentionList } from './useMentionList';
import { useWorkspace, useWorkspaceService } from './workspace';
import { WorkspaceRow } from './WorkspaceRow';

const EMPTY_COMPOSER_STORE = createStore<ChatComposerData>(() => EMPTY_CHAT_COMPOSER);
const NO_CHIPS: readonly Attachment[] = [];
const NO_SESSIONS: readonly SessionView[] = [];

/** 芯片前的图标：文件夹、图片、别的文件各一种。 */
const CHIP_ICON: Readonly<Record<AttachmentKind, 'folder' | 'photo' | 'file'>> = {
  folder: 'folder',
  image: 'photo',
  file: 'file',
};

/**
 * 输入框：成员回话时回车排队、Ctrl+回车下一步就发。附件不上传，把它在本机的位置跟着这句话一起发给成员；
 * 点回形针选、@ 菜单里选文件或文件夹、Ctrl+V 粘贴复制的文件，或者把文件、文件夹拖到中栏任意处（规格 01 第 88–90 行）。
 * 回答里划选的段落挂成引用块（「添加到会话」「回复」），和正文一起发。
 * 没发的字、引用块和附件按对话各留一份草稿：切走再切回来、重启以后都还在，发出去才清掉。
 */
export function Composer({
  group,
  sessionId,
  running,
  lookOf,
  archived,
  autoFocus,
}: {
  group: GroupView | null;
  sessionId: string;
  running: readonly string[];
  lookOf: (memberId: string) => MemberLook;
  archived: boolean;
  autoFocus: boolean;
}) {
  // 你动过之前，正文和附件跟着这个对话存着的草稿走；一动就换成你手上的这份。
  const [localValue, setLocalValue] = useState<string | null>(null);
  const [localChips, setLocalChips] = useState<readonly Attachment[] | null>(null);
  // 光标位置和在不在框里：打「@」弹点名名单要按光标前的字判断。
  const [caret, setCaret] = useState(0);
  const [focused, setFocused] = useState(false);
  const [dropping, setDropping] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const sendError = useWorkspace((store) => store.sendError);
  const allPaused = useWorkspace((store) => store.allPaused);
  const memberPauses = useWorkspace((store) => store.memberPauses);
  // 新对话发第一句时按设置「新会话默认接谁」建会话、拉进那位成员：临时新对话不算没成员。
  const pendingNew = useWorkspace((store) => store.newSessionPending);
  const noMembers = group !== null && group.members.length === 0 && !pendingNew;
  const hasMessages = useWorkspace(
    (store) => sessionId !== '' && (store.timelines[sessionId]?.items.length ?? 0) > 0,
  );
  // 没成员且一条消息都没有：中栏空状态已经说了原因和去处，框下不再重复挂提示。
  const emptyNoMembers = noMembers && !hasMessages;
  const ws = useWorkspaceService();
  const composer = useService(CHAT_COMPOSER);
  const pushed = useStore(
    composer?.store ?? EMPTY_COMPOSER_STORE,
    (state) => state.bySession[sessionId],
  );
  const draftKey = draftKeyOf(sessionId, group?.id ?? '');
  const saved = useWorkspace((store) => (draftKey === '' ? undefined : store.drafts[draftKey]));
  // 草稿里存的是引用块加正文的整段字：拆开，框上画引用块，框里只放正文。
  const raw = composerValue(localValue, pushed, saved);
  const { quotes, body: value } = splitQuotes(raw);
  const chips = localChips ?? saved?.attachments ?? NO_CHIPS;
  const sessions = useWorkspace((store) => store.sessions ?? NO_SESSIONS);
  // 底栏的权限档、模式和下方一行的工作区：会话自己的那份，还没发第一句时是临时新对话上先选的。
  const session = useWorkspace((store) =>
    sessionId === '' ? undefined : store.sessions.find((item) => item.id === sessionId),
  );
  const pendingScope = useWorkspace((store) => store.pendingScope);
  const scope = useMemo(
    () => scopeOf(sessionId, session, pendingScope),
    [sessionId, session, pendingScope],
  );
  const { settings: scopeSettings, reload: reloadScopeSettings } = useScopeSettings();
  // 斜杠菜单里切模式没切成：浮层已经关了，原因写在框下。
  const [scopeError, setScopeError] = useState('');
  const host = useHost();
  const portable = usePortableState();
  const storageBlocked = portable?.storageFault !== null && portable?.storageFault !== undefined;
  const field = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);

  // S24：新对话一开就把光标放进输入框；换对话时不抢焦点。
  useEffect(() => {
    if (autoFocus) {
      field.current?.focus();
    }
  }, [autoFocus, sessionId]);

  /** 还没交后端的那份草稿：停手一会儿再交；切对话、发出去、关掉时当场交或作废。 */
  const pending = useRef<{ key: string; draft: ComposerDraft } | null>(null);
  const timer = useRef<number | null>(null);
  const cancelSave = useCallback((): void => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    pending.current = null;
  }, []);
  const flushSave = useCallback((): void => {
    const next = pending.current;
    cancelSave();
    if (next !== null) {
      ws.saveDraft(next.key, next.draft);
    }
  }, [cancelSave, ws]);
  const remember = useCallback(
    (text: string, attachments: readonly Attachment[]): void => {
      if (draftKey === '' || archived) return;
      pending.current = { key: draftKey, draft: { text, attachments } };
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(flushSave, DRAFT_SAVE_DELAY_MS);
    },
    [archived, draftKey, flushSave],
  );
  // 拖放的监听、塞进来的话要用此刻的正文、引用和附件：经这个引用取，不必跟着每个字重挂。
  const latest = useRef({ raw, value, quotes, chips });
  // 此刻是哪个对话的输入框：发出去等回话时切走了，没发成的话不能落进新对话的框。
  const currentKey = useRef(draftKey);
  useEffect(() => {
    latest.current = { raw, value, quotes, chips };
    currentKey.current = draftKey;
  });
  /** 换正文：引用块原样留着。 */
  const setText = (next: string): void => {
    const whole = withQuotes(next, latest.current.quotes);
    setLocalValue(whole);
    remember(whole, latest.current.chips);
  };
  /** 换引用块：正文原样留着。 */
  const setQuotes = useCallback(
    (next: readonly Quote[]): void => {
      const whole = withQuotes(latest.current.value, next);
      latest.current = { ...latest.current, raw: whole, quotes: next };
      setLocalValue(whole);
      remember(whole, latest.current.chips);
    },
    [remember],
  );
  /** 字换好后把光标放回框里 caretAt 处。 */
  const placeCaret = (caretAt: number): void => {
    setCaret(caretAt);
    window.requestAnimationFrame(() => {
      field.current?.focus();
      field.current?.setSelectionRange(caretAt, caretAt);
    });
  };
  // 光标前打了「@…」时弹出点名名单；和 @ 按钮列的是同一份，挑中的换掉「@…」。
  // 分工规则里各成员允不允许接活：没点名时那句说清默认接收人会不会接。
  const [ruleEnabled, setRuleEnabled] = useState<Readonly<Record<string, boolean>>>({});
  useEffect(() => onRuleEnabled(setRuleEnabled), []);
  const choices = useMentionList(group, ruleEnabled);
  // 没 @ 谁时这句交给谁：设置「分工规则」里的「没点名时发给」，默认风。
  const [defaultTarget, setDefaultTarget] = useState('feng');
  useEffect(() => onChatDefaultTarget(setDefaultTarget), []);
  const setAttachments = useCallback(
    (next: readonly Attachment[]): void => {
      latest.current = { ...latest.current, chips: next };
      setLocalChips(next);
      remember(latest.current.raw, next);
    },
    [remember],
  );
  const addAttachments = useCallback(
    (picked: readonly Attachment[]): void => {
      if (picked.length === 0) return;
      setAttachments([...latest.current.chips, ...picked]);
    },
    [setAttachments],
  );
  // 光标前打了「/…」时弹出斜杠菜单：模板换掉「/…」，模式切过去，技能写上并挂上它的说明，命令去掉「/…」直接做。
  const slash = useSlashPicker({
    value,
    caret,
    enabled: focused && !archived,
    put: (next, caretAt) => {
      setText(next);
      placeCaret(caretAt);
    },
    mode: scope.mode,
    onMode: (mode) => {
      setScopeError('');
      chooseMode(ws, sessionId, mode).catch((error: unknown) => {
        setScopeError(`没切到「${CHAT_MODE_LABELS[mode]}」模式：${messageOf(error)}。再选一次试试`);
      });
    },
    onSkill: (file) => addAttachments([file]),
  });
  // @ 一个会话：那段记录取回来挂成引用块；没取到写在框下。
  const [quoteError, setQuoteError] = useState('');
  const mentions = useMentionPicker({
    value,
    caret,
    enabled: focused && !archived,
    choices,
    lookOf,
    sessions,
    currentSessionId: sessionId,
    put: (next, caretAt) => {
      setText(next);
      placeCaret(caretAt);
    },
    onSession: (session) => {
      setQuoteError('');
      fetchSessionMarkdown(session.id)
        .then((markdown) => {
          if (markdown.trim() === '') {
            setQuoteError(`「${session.title}」里还没有能引用的内容`);
            return;
          }
          setQuotes([...latest.current.quotes, sessionQuote(session.title, markdown)]);
        })
        .catch((error: unknown) => {
          setQuoteError(
            `没能引用「${session.title}」：${error instanceof Error ? error.message : String(error)}`,
          );
        });
    },
    onFile: () => file.current?.click(),
    onFolder: () => {
      void pickFolder('选一个文件夹附上').then((path) => {
        if (path !== '') addAttachments([folderAttachment(path)]);
        field.current?.focus();
      });
    },
  });

  // 时间线上划选后点「添加到会话」「回复」：收走这个对话的那几段，挂成引用块，光标进框接着写。
  const incoming = useStore(quoteBus, (data) => pendingQuotes(data, sessionId));
  useEffect(() => {
    if (incoming.length === 0 || archived) return;
    const taken = takeQuotes(sessionId);
    if (taken.length === 0) return;
    setQuotes([...latest.current.quotes, ...taken]);
    window.requestAnimationFrame(() => field.current?.focus());
  }, [incoming, sessionId, archived, setQuotes]);
  // 右栏文件树「添加到会话」送来的文件：和拖进来的一样挂成附件。
  const incomingFiles = useStore(quoteBus, (data) => pendingAttachments(data, sessionId));
  useEffect(() => {
    if (incomingFiles.length === 0 || archived) return;
    const taken = takeAttachments(sessionId);
    if (taken.length === 0) return;
    addAttachments(taken);
    window.requestAnimationFrame(() => field.current?.focus());
  }, [incomingFiles, sessionId, archived, addAttachments]);

  // 换对话：上一个对话没交的草稿当场交，框里换成这个对话的。
  useEffect(() => {
    setLocalValue(null);
    setLocalChips(null);
    setCaret(0);
    setQuoteError('');
    setScopeError('');
    return flushSave;
  }, [draftKey, flushSave]);

  // 别的地方塞进来的话（比如「问管家」）：放进框里，也当草稿存起来。
  useEffect(() => {
    if (pushed === undefined) return;
    setLocalValue(pushed.text);
    if (draftKey !== '') {
      pending.current = {
        key: draftKey,
        draft: { text: pushed.text, attachments: latest.current.chips },
      };
      flushSave();
    }
    field.current?.focus();
    composer?.clearDraft(sessionId);
  }, [composer, pushed, sessionId, draftKey, flushSave]);

  // 拖文件到中栏任意处：输入框外圈出虚线，松手就放进这条消息。已归档的对话不收。
  useEffect(() => {
    const area = root.current?.closest('.sheet');
    if (area === null || area === undefined || archived) {
      return undefined;
    }
    let depth = 0;
    // 文件和文件夹拖进来都带「Files」：文件夹也按位置挂上，路径末尾带分隔符。
    const carriesFiles = (event: DragEvent): boolean =>
      event.dataTransfer?.types.includes('Files') === true;
    const enter = (event: DragEvent): void => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      depth += 1;
      setDropping(true);
    };
    const over = (event: DragEvent): void => {
      if (carriesFiles(event)) event.preventDefault();
    };
    const leave = (event: DragEvent): void => {
      if (!carriesFiles(event)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDropping(false);
    };
    const drop = (event: DragEvent): void => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      depth = 0;
      setDropping(false);
      addAttachments(attachmentsOf(transferItems(event.dataTransfer)));
      field.current?.focus();
    };
    const target = area as HTMLElement;
    target.addEventListener('dragenter', enter);
    target.addEventListener('dragover', over);
    target.addEventListener('dragleave', leave);
    target.addEventListener('drop', drop);
    return () => {
      target.removeEventListener('dragenter', enter);
      target.removeEventListener('dragover', over);
      target.removeEventListener('dragleave', leave);
      target.removeEventListener('drop', drop);
    };
  }, [archived, addAttachments]);

  const blocked = storageBlocked
    ? '移动硬盘断开了，暂时发不出去'
    : noMembers
      ? '这个会话还没有能接话的成员，发了也没人接'
      : '';
  // 位置拿不到的附件发出去成员也读不到：先移除它再发
  const unreadable = chips.filter((chip) => chip.path === '');
  // S24：已归档对话只读，恢复后才能接着说。
  const canSend =
    !archived &&
    !storageBlocked &&
    blocked === '' &&
    unreadable.length === 0 &&
    (value.trim() !== '' || chips.length > 0 || quotes.length > 0);

  /** 有成员在回话时回车先排队，成员都回完了按顺序自动发；Ctrl+回车不排队，下一步就交给成员。 */
  async function send(now: boolean): Promise<void> {
    if (!canSend) {
      return;
    }
    // 原样留着引用块和正文的整段字：没发成要放回去。
    const typed = raw;
    const files = chips;
    const sentKey = draftKey;
    const body = withAttachments(typed, files);
    // 发出去之前把没交的草稿作废：不然它晚一步交上去，刚发出去的话又回到框里。
    cancelSave();
    setLocalValue('');
    setLocalChips([]);
    const sent = running.length > 0 && !now ? await ws.enqueue(body) : await ws.send(body);
    if (!sent) {
      if (failedSendPlacement(sentKey, currentKey.current) === 'box') {
        setLocalValue(typed);
        setLocalChips(files);
        remember(typed, files);
      } else if (sentKey !== '' && !archived) {
        ws.saveDraft(sentKey, { text: typed, attachments: files });
      }
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (slash.onKeyDown(event) || mentions.onKeyDown(event)) {
      return;
    }
    if (event.key === 'Enter' && event.shiftKey) {
      return;
    }
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) {
      return;
    }
    event.preventDefault();
    void send(event.ctrlKey);
  }

  /** @ 按钮、/ 按钮：在光标处打一个「@」或「/」（前面不是空白就先补空格），弹出同一份菜单。 */
  function openMenu(mark: '@' | '/'): void {
    const at = field.current?.selectionStart ?? value.length;
    const before = value.slice(0, at);
    const spacer = before === '' || /\s$/u.test(before) ? '' : ' ';
    const inserted = spacer + mark;
    setText(before + inserted + value.slice(at));
    setFocused(true);
    placeCaret(at + inserted.length);
  }

  /** Ctrl+V：剪贴板里有文件、文件夹、图片就按本机位置挂上；只有字就照常贴字。 */
  function onPaste(event: ClipboardEvent<HTMLTextAreaElement>): void {
    const pasted = pastedAttachments(event.clipboardData);
    if (!pasted.handled) return;
    event.preventDefault();
    addAttachments(pasted.attachments);
  }

  const hintId = 'composer-hint';
  // 停写横幅和占位字已经说了原因，框下不再重复；入口也不跟着停写乱配。
  const notice = !emptyNoMembers && !storageBlocked && blocked !== '';
  // 确实在回话的成员：全群暂停、被暂停的成员接不了话，和后端「能接话的成员」同一个口径。
  const liveRunning = allPaused
    ? 0
    : running.filter((memberId) => !(memberId in memberPauses)).length;
  // 框里有字、没 @ 谁、也没别的话要说时，写清这句交给谁，带「改」跳到设置那一行。
  const mentioned =
    value.includes('@' + MENTION_ALL) ||
    choices.some((choice) => value.includes('@' + mentionToken(choice.label, choice.id)));
  // 点名的成员（@所有人不算点名具体成员）：这些都不在岗就是发出去没人接，别再提示「成员还在回话」。
  const mentionedChoices = mentioned
    ? choices.filter((choice) => value.includes('@' + mentionToken(choice.label, choice.id)))
    : [];
  const nobodyComes =
    mentionedChoices.length > 0 && mentionedChoices.every((choice) => !choice.onDuty);
  const hint = allPaused
    ? '全部暂停中，发出去的话等继续后才有人接'
    : notice
      ? blocked
      : sendError !== ''
        ? sendError
        : scopeError !== ''
          ? scopeError
          : unreadable.length > 0
            ? '有附件没附上，先移除它再发'
            : quoteError !== ''
              ? quoteError
              : nobodyComes
                ? `@${mentionedChoices.map((choice) => choice.label).join('、@')} 不在岗，发出去没人接`
                : liveRunning > 0
                  ? '成员还在回话：回车排队，Ctrl+回车下一步就发'
                  : '';
  const hintAction =
    !allPaused && !storageBlocked && noMembers && !emptyNoMembers
      ? { label: '开新对话', run: () => host.commands.run('groups.newSession') }
      : nobodyComes
        ? {
            label: '去分工规则',
            run: () => host.navigation.request('settings', { targetId: 'dispatch.rules' }),
          }
        : null;
  const hintIsError = hint !== '' && (hint === sendError || hint === scopeError);
  const addressee =
    hint === '' && !archived && !mentions.open && value.trim() !== '' && !mentioned
      ? addresseeOf(choices, defaultTarget)
      : null;
  return (
    <div ref={root} className="composer">
      <QueueBar sessionId={sessionId} />
      <GoalProgress sessionId={sessionId} scope={scope} lookOf={lookOf} />
      <Popover.Root
        open={slash.open || mentions.open}
        onOpenChange={(next) => {
          slash.onOpenChange(next);
          mentions.onOpenChange(next);
        }}
      >
        <Popover.Anchor asChild>
          <div className={dropping ? 'composer-box is-drop' : 'composer-box'}>
            {dropping && <p className="composer-drop">松手就放进这条消息</p>}
            {quotes.length > 0 && (
              <ul className="composer-quotes" aria-label="引用" data-kind="composer-quotes">
                {quotes.map((quote, index) => (
                  <li
                    key={String(index) + quote.from}
                    className="composer-quote"
                    data-kind={quote.kind === 'reply' ? 'quote-reply' : 'quote-add'}
                    title={quote.text}
                  >
                    <Icon name={quote.kind === 'reply' ? 'reply' : 'quote'} small />
                    <span className="composer-quote-from">
                      {quote.kind === 'reply' ? '回复 ' : ''}
                      {quote.from}
                    </span>
                    <span className="composer-quote-text">{quoteExcerpt(quote.text)}</span>
                    <button
                      type="button"
                      className="attachment-remove"
                      aria-label={'移除这段引用'}
                      onClick={() => setQuotes(quotes.filter((_, at) => at !== index))}
                    >
                      <Icon name="x" small />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {chips.length > 0 && (
              <div className="attachment-chips" data-kind="attachment-chips">
                {chips.map((chip, index) => (
                  <span
                    key={chip.path + chip.name + String(index)}
                    className={chip.path === '' ? 'attachment-chip is-bad' : 'attachment-chip'}
                    title={chip.path === '' ? chip.name : chip.path}
                    data-kind={attachmentKind(chip)}
                  >
                    <Icon name={CHIP_ICON[attachmentKind(chip)]} small />
                    <span className="attachment-name">{chip.name}</span>
                    {chip.size !== undefined && (
                      <span className="attachment-size">{fileSizeText(chip.size)}</span>
                    )}
                    <button
                      type="button"
                      className="attachment-remove"
                      aria-label={'移除' + chip.name}
                      onClick={() => setAttachments(chips.filter((item) => item !== chip))}
                    >
                      <Icon name="x" small />
                    </button>
                  </span>
                ))}
                {unreadable.length > 0 && (
                  <p className="attachment-error">
                    没能附上「{unreadable.map((chip) => chip.name).join('、')}
                    」：它没存在电脑上（截图、网页里的图要先存成文件）。移除它，存好后拖进来或点「添加附件」
                  </p>
                )}
              </div>
            )}
            <textarea
              ref={field}
              className="composer-field"
              disabled={archived}
              aria-label="消息输入框"
              aria-describedby={hint === '' && addressee === null ? undefined : hintId}
              aria-activedescendant={slash.activeId ?? mentions.activeId}
              placeholder={
                storageBlocked ? '移动硬盘断开了，暂时发不出去' : '@ 一个成员，或直接说要做什么'
              }
              rows={1}
              value={value}
              onChange={(event) => {
                setText(event.target.value);
                setCaret(event.target.selectionStart);
                if (sendError !== '') {
                  ws.clearSendError();
                }
                if (scopeError !== '') setScopeError('');
              }}
              onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              onKeyDown={onKeyDown}
              onPaste={onPaste}
            />
            {/* 真正选文件的框藏起来、不进 Tab 和读屏：人只碰下面那个「添加附件」按钮，免得同一件事两个入口两个名字 */}
            <input
              ref={file}
              className="visually-hidden"
              type="file"
              multiple
              tabIndex={-1}
              aria-hidden="true"
              aria-label="选择附件"
              onChange={(event) => {
                addAttachments(attachmentsOf(transferItems(event.target)));
                event.target.value = '';
                field.current?.focus();
              }}
            />
            {/* 底栏：左边附件、@、/、权限档、模式；右边停止、发送（界面架构重整「输入框体系」）。 */}
            <div className="composer-bar">
              <button
                type="button"
                className="icon-btn"
                aria-label="添加附件"
                title="添加附件"
                disabled={archived}
                onClick={() => file.current?.click()}
              >
                <Icon name="paperclip" small />
              </button>
              <button
                type="button"
                className="icon-btn"
                aria-label="@ 成员、会话、文件"
                title="@ 成员、会话、文件"
                disabled={archived}
                onClick={() => openMenu('@')}
              >
                <Icon name="at" />
              </button>
              <button
                type="button"
                className="icon-btn"
                aria-label="模板和命令"
                title="模板和命令"
                disabled={archived}
                onClick={() => openMenu('/')}
              >
                <Icon name="slash" />
              </button>
              <PermissionTierPicker
                sessionId={sessionId}
                sessionTier={scope.tier}
                settings={scopeSettings}
                reloadSettings={reloadScopeSettings}
                disabled={archived}
              />
              <ModeSwitch
                sessionId={sessionId}
                scope={scope}
                settings={scopeSettings}
                reloadSettings={reloadScopeSettings}
                disabled={archived}
              />
              <span className="composer-bar-end">
                {running.length > 0 && (
                  <button
                    type="button"
                    className="btn"
                    title="停下这个对话里所有成员这一轮，已改的文件不会撤回"
                    onClick={() => void ws.stop(sessionId)}
                  >
                    <Icon name="stop" small />
                    停止
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-primary"
                  aria-disabled={!canSend}
                  aria-describedby={hint === '' && addressee === null ? undefined : hintId}
                  onClick={() => void send(false)}
                >
                  <Icon name="send" small />
                  发送
                </button>
              </span>
            </div>
          </div>
        </Popover.Anchor>
        {slash.content}
        {mentions.content}
      </Popover.Root>
      <WorkspaceRow sessionId={sessionId} workspaces={scope.workspaces} disabled={archived} />
      {archived ? (
        <p id={hintId} className="composer-hint">
          这个对话已归档，恢复后才能接着说{' '}
          <button
            type="button"
            className="link-btn"
            onClick={() => host.commands.run('groups.restoreCurrent')}
          >
            恢复
          </button>
        </p>
      ) : addressee !== null ? (
        <p id={hintId} className={addressee.warn ? 'composer-hint is-notice' : 'composer-hint'}>
          {addressee.text}{' '}
          <button
            type="button"
            className="link-btn"
            onClick={() =>
              host.navigation.request('settings', { targetId: 'dispatch.chatDefaultTarget' })
            }
          >
            改
          </button>
        </p>
      ) : (
        hint !== '' && (
          <p
            id={hintId}
            className={
              hintIsError
                ? 'composer-hint is-error'
                : notice || nobodyComes
                  ? 'composer-hint is-notice'
                  : 'composer-hint'
            }
            role={hintIsError ? 'alert' : allPaused || nobodyComes ? 'status' : undefined}
          >
            {hint}
            {hintAction !== null && (
              <>
                {' '}
                <button type="button" className="link-btn" onClick={hintAction.run}>
                  {hintAction.label}
                </button>
              </>
            )}
          </p>
        )
      )}
    </div>
  );
}
