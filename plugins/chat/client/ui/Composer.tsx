import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  CHAT_COMPOSER,
  createStore,
  draftKeyOf,
  EMPTY_CHAT_COMPOSER,
  fileSizeText,
  Icon,
  onChatDefaultTarget,
  onRuleEnabled,
  pathForFile,
  Popover,
  useHost,
  usePortableState,
  useService,
  useStore,
  withAttachments,
  type Attachment,
  type ChatComposerData,
  type ComposerDraft,
  type GroupView,
  type MemberLook,
} from '@host';
import { composerValue, DRAFT_SAVE_DELAY_MS, failedSendPlacement } from './composer-draft';
import { MentionMenu, useMentionPicker } from './MentionList';
import { MENTION_ALL, mentionToken } from './mention-token';
import { QueueBar } from './QueueBar';
import { useSlashPicker } from './SlashPicker';
import { addresseeOf, useMentionList } from './useMentionList';
import { useWorkspace, useWorkspaceService } from './workspace';

const EMPTY_COMPOSER_STORE = createStore<ChatComposerData>(() => EMPTY_CHAT_COMPOSER);
const NO_CHIPS: readonly Attachment[] = [];

/** 选的、拖进来的文件记成芯片：名字、本机位置、大小；位置拿不到的芯片标红，发之前要移除。 */
function chipsOf(files: FileList | null | undefined): readonly Attachment[] {
  return Array.from(files ?? []).map((file) => ({
    name: file.name,
    path: pathForFile(file),
    size: file.size,
  }));
}

/**
 * 输入框：成员回话时回车排队、Ctrl+回车下一步就发。附件不上传，把它在本机的位置跟着这句话一起发给成员；
 * 点回形针选，或者把文件拖到中栏任意处（规格 01 第 88–90 行）。
 * 没发的字和附件按对话各留一份草稿：切走再切回来、重启以后都还在，发出去才清掉。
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
  const noMembers = group !== null && group.members.length === 0;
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
  const value = composerValue(localValue, pushed, saved);
  const chips = localChips ?? saved?.attachments ?? NO_CHIPS;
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
  // 拖放的监听、塞进来的话要用此刻的正文和附件：经这个引用取，不必跟着每个字重挂。
  const latest = useRef({ value, chips });
  // 此刻是哪个对话的输入框：发出去等回话时切走了，没发成的话不能落进新对话的框。
  const currentKey = useRef(draftKey);
  useEffect(() => {
    latest.current = { value, chips };
    currentKey.current = draftKey;
  });
  const setText = (next: string): void => {
    setLocalValue(next);
    remember(next, chips);
  };
  /** 字换好后把光标放回框里 caretAt 处。 */
  const placeCaret = (caretAt: number): void => {
    setCaret(caretAt);
    window.requestAnimationFrame(() => {
      field.current?.focus();
      field.current?.setSelectionRange(caretAt, caretAt);
    });
  };
  // 框里只打了「/…」时弹出提示词模板；挑中的正文换掉「/…」。
  const slash = useSlashPicker(value, archived, (body) => {
    setText(body);
    field.current?.focus();
  });
  // 光标前打了「@…」时弹出点名名单；和 @ 按钮列的是同一份，挑中的换掉「@…」。
  // 分工规则里各成员允不允许接活：没点名时那句说清默认接收人会不会接。
  const [ruleEnabled, setRuleEnabled] = useState<Readonly<Record<string, boolean>>>({});
  useEffect(() => onRuleEnabled(setRuleEnabled), []);
  const choices = useMentionList(group, ruleEnabled);
  // 没 @ 谁时这句交给谁：设置「分工规则」里的「没点名时发给」，默认风。
  const [defaultTarget, setDefaultTarget] = useState('feng');
  useEffect(() => onChatDefaultTarget(setDefaultTarget), []);
  const mentions = useMentionPicker({
    value,
    caret,
    enabled: focused && !archived,
    choices,
    lookOf,
    put: (next, caretAt) => {
      setText(next);
      placeCaret(caretAt);
    },
  });
  const setAttachments = useCallback(
    (next: readonly Attachment[]): void => {
      setLocalChips(next);
      remember(latest.current.value, next);
    },
    [remember],
  );

  // 换对话：上一个对话没交的草稿当场交，框里换成这个对话的。
  useEffect(() => {
    setLocalValue(null);
    setLocalChips(null);
    setCaret(0);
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
      const picked = chipsOf(event.dataTransfer?.files);
      setAttachments([...latest.current.chips, ...picked]);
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
  }, [archived, setAttachments]);

  const blocked = storageBlocked
    ? '移动硬盘断开了，暂时发不出去'
    : noMembers
      ? '这个帮手小组还没有成员，发了也没人接'
      : '';
  // 位置拿不到的附件发出去成员也读不到：先移除它再发
  const unreadable = chips.filter((chip) => chip.path === '');
  // S24：已归档对话只读，恢复后才能接着说。
  const canSend =
    !archived &&
    !storageBlocked &&
    blocked === '' &&
    unreadable.length === 0 &&
    (value.trim() !== '' || chips.length > 0);

  /** 有成员在回话时回车先排队，成员都回完了按顺序自动发；Ctrl+回车不排队，下一步就交给成员。 */
  async function send(now: boolean): Promise<void> {
    if (!canSend) {
      return;
    }
    const typed = value;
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

  /** @ 按钮点中一个：插在光标处，前后补空格。 */
  function mention(token: string): void {
    const at = field.current?.selectionStart ?? value.length;
    const before = value.slice(0, at);
    const spacer = before === '' || /\s$/.test(before) ? '' : ' ';
    const inserted = spacer + '@' + token + ' ';
    setText(before + inserted + value.slice(at));
    placeCaret(at + inserted.length);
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
        : unreadable.length > 0
          ? '有附件没附上，先移除它再发'
          : nobodyComes
            ? `@${mentionedChoices.map((choice) => choice.label).join('、@')} 不在岗，发出去没人接`
            : liveRunning > 0
              ? '成员还在回话：回车排队，Ctrl+回车下一步就发'
              : '';
  const hintAction =
    !allPaused && !storageBlocked && noMembers && !emptyNoMembers
      ? { label: '去加成员', run: () => host.commands.run('groups.openSettings') }
      : nobodyComes
        ? {
            label: '去分工规则',
            run: () => host.navigation.request('settings', { targetId: 'dispatch.rules' }),
          }
        : null;
  const addressee =
    hint === '' && !archived && !mentions.open && value.trim() !== '' && !mentioned
      ? addresseeOf(choices, defaultTarget)
      : null;
  return (
    <div ref={root} className="composer">
      <QueueBar sessionId={sessionId} />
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
            {chips.length > 0 && (
              <div className="attachment-chips" data-kind="attachment-chips">
                {chips.map((chip, index) => (
                  <span
                    key={chip.path + chip.name + String(index)}
                    className={chip.path === '' ? 'attachment-chip is-bad' : 'attachment-chip'}
                    title={chip.path === '' ? chip.name : chip.path}
                  >
                    <Icon name="file" small />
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
                    」：找不到它在电脑上的位置。移除它，再点「添加附件」从电脑里选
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
              }}
              onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              onKeyDown={onKeyDown}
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
                const picked = chipsOf(event.target.files);
                setAttachments([...chips, ...picked]);
                event.target.value = '';
              }}
            />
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
            <MentionMenu
              choices={choices}
              lookOf={lookOf}
              disabled={archived || choices.length === 0}
              onPick={mention}
            />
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
          </div>
        </Popover.Anchor>
        {slash.content}
        {mentions.content}
      </Popover.Root>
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
              sendError !== ''
                ? 'composer-hint is-error'
                : notice || nobodyComes
                  ? 'composer-hint is-notice'
                  : 'composer-hint'
            }
            role={sendError !== '' ? 'alert' : allPaused || nobodyComes ? 'status' : undefined}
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
