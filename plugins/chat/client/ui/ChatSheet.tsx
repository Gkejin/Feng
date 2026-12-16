import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  APPROVALS,
  AWAITING_INPUT_LABEL,
  EMPTY_APPROVALS_STORE,
  Icon,
  Slot,
  sessionsAwaitingInput,
  shownSessionId,
  useHost,
  useMemberLook,
  useService,
  useStore,
} from '@host';
import { BUTLER_GROUP_ID } from '@feng/contracts';
import { Composer } from './Composer';
import { MAIN_CHAT_GROUP_NAME } from './FirstChat';
import { SelectionMenu } from './SelectionMenu';
import { AsideButton, ExportButton, ForkSource, SessionNotice } from './SessionTools';
import { sheetMetaTier, shortMembersLabel, type SheetMetaTier } from './sheet-meta';
import { Timeline } from './Timeline';
import { useWorkspace, useWorkspaceService } from './workspace';

const NO_MEMBERS: readonly string[] = [];

/** 中栏那张纸：会话标题和成员、时间线、输入框。还没有会话时整张纸只给一个动作：开新对话。 */
export function ChatSheet() {
  const ready = useWorkspace((store) => store.ready);
  const group = useWorkspace(
    (store) => store.groups.find((item) => item.id === store.activeGroupId) ?? null,
  );
  const sessionId = useWorkspace((store) => shownSessionId(store));
  const title = useWorkspace((store) => {
    if (store.newSessionPending) {
      return '新对话';
    }
    const id = shownSessionId(store);
    return id === '' ? '' : (store.sessions.find((item) => item.id === id)?.title ?? '新对话');
  });
  // 还没会话时写这页落在哪：首启那个群在库里叫「主助手」，界面上一律叫「主对话」；别的群写它的名字。
  const placeTitle =
    group === null ? '新对话' : group.id === BUTLER_GROUP_ID ? MAIN_CHAT_GROUP_NAME : group.name;
  const headTitle = title === '' ? placeTitle : title;
  const archived = useWorkspace((store) => {
    const id = shownSessionId(store);
    return id === '' ? false : (store.sessions.find((item) => item.id === id)?.archived ?? false);
  });
  const newSessionPending = useWorkspace((store) => store.newSessionPending);
  const running = useWorkspace((store) =>
    sessionId === '' ? NO_MEMBERS : (store.running[sessionId] ?? NO_MEMBERS),
  );
  const host = useHost();
  const lookOf = useMemberLook(useWorkspaceService());

  // 页头一行写会话标题（单行省略、全文进悬停）；副行两段：成员、状态；状态永不截，放不下先收成员名。
  // 量「完整副行」的自然宽决定要不要收成员名；量不到（首帧、无 DOM）时按全列起，随后纠正。
  const metaRef = useRef<HTMLSpanElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const [tier, setTier] = useState<SheetMetaTier>('roomy');
  const memberLabels = group === null ? [] : group.members.map((member) => lookOf(member.id).label);
  const memberNames = memberLabels.join('、');
  const shortNames = shortMembersLabel(memberLabels);
  // 有问答卡等你回答时，状态那段说「需要您的输入」，盖过「N 个在回话」（成员正停着等你）。
  const awaiting = useStore(
    useService(APPROVALS)?.store ?? EMPTY_APPROVALS_STORE,
    (data) => sessionId !== '' && sessionsAwaitingInput(data).has(sessionId),
  );
  const liveText = awaiting
    ? AWAITING_INPUT_LABEL
    : running.length > 0
      ? `${running.length} 个在回话`
      : '';

  useLayoutEffect(() => {
    const meta = metaRef.current;
    const measure = measureRef.current;
    if (meta === null || measure === null) return;
    const update = (): void => {
      setTier(sheetMetaTier(meta.clientWidth, measure.offsetWidth));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(meta);
    return () => observer.disconnect();
  }, [memberNames, liveText]);

  // S24：Ctrl+N 在任何输入法状态下都开新对话；输入框本体的按键先处理，不在这里拦。
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'n') {
        event.preventDefault();
        // 整页（任务中心、记忆、设置）盖着对话时不开：新对话开在底下，人看不见。
        if (document.querySelector('.plugin-page, .memory-page, .settings-page') !== null) return;
        host.commands.run('groups.newSession');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [host]);

  if (!ready || group === null) {
    return (
      <>
        <div className="sheet-empty">
          {ready ? (
            <>
              <h2 className="sheet-empty-title">还没有会话</h2>
              <p className="flow-hint">新建一个会话，说一句要做什么，成员会在这里回话。</p>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => host.commands.run('groups.newSession')}
              >
                <Icon name="plus" small />
                新对话
              </button>
            </>
          ) : (
            <p className="flow-hint">正在读取会话…</p>
          )}
        </div>
      </>
    );
  }

  return (
    <>
      <header className="sheet-head">
        <div className="sheet-heading">
          {/* 没有小组这一层：有会话时页头写正看着的会话；没会话时写落在哪，首启那个群不露库里的「主助手」。 */}
          <h2 className="sheet-title" title={headTitle}>
            {headTitle}
          </h2>
          <span className="sheet-meta" ref={metaRef}>
            {memberNames !== '' && (
              <>
                <span className="meta-members">{tier === 'roomy' ? memberNames : shortNames}</span>
                {liveText !== '' && (
                  <span className="meta-sep" aria-hidden="true">
                    {' · '}
                  </span>
                )}
              </>
            )}
            {liveText !== '' && <span className="meta-status">{liveText}</span>}
          </span>
          <span className="sheet-meta-measure" ref={measureRef} aria-hidden="true">
            {[memberNames, liveText].filter((part) => part !== '').join(' · ')}
          </span>
        </div>
        <div className="sheet-head-actions">
          <Slot name="chat.header-actions" props={{}} />
          <AsideButton sessionId={sessionId} />
          <ExportButton sessionId={sessionId} />
          {/* 最常用的这个写出字来，别的图标靠悬停说明（挑刺 2026-12-01 第 11 条） */}
          <button
            type="button"
            className="ctl sheet-new-btn"
            title="新对话（Ctrl+N）"
            onClick={() => host.commands.run('groups.newSession')}
          >
            <Icon name="plus" small />
            新对话
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="会话成员"
            title="会话成员"
            onClick={() => host.commands.run('groups.openSettings')}
          >
            <Icon name="users" />
          </button>
        </div>
      </header>
      <ForkSource sessionId={sessionId} />
      <SessionNotice />
      {/* 群里没成员、也没开新对话时说缺成员；开了新对话就不拦：发第一句时按默认成员建会话、拉人进来 */}
      {group.members.length === 0 && sessionId === '' && !newSessionPending ? (
        <div className="sheet-empty">
          <h2 className="sheet-empty-title">这个会话还没有能接话的成员</h2>
          <p className="flow-hint">开一个新对话，按设置里定的默认成员接话。</p>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => host.commands.run('groups.newSession')}
          >
            <Icon name="plus" small />
            新对话
          </button>
        </div>
      ) : newSessionPending ? (
        <div className="flow">
          <div className="flow-empty">
            <p className="flow-empty-title">新对话</p>
            <p className="flow-hint">在下面的输入框说一句要做什么，第一句话就是这个对话的名字</p>
          </div>
        </div>
      ) : sessionId === '' ? (
        <div className="flow">
          <div className="flow-empty">
            <p className="flow-empty-title">这个会话还没有消息</p>
            <p className="flow-hint">在下面的输入框说一句要做什么，成员会在这里回话</p>
          </div>
        </div>
      ) : (
        <Timeline
          key={sessionId}
          sessionId={sessionId}
          lookOf={lookOf}
          noMembers={group.members.length === 0}
        />
      )}
      {sessionId !== '' && !archived && <SelectionMenu sessionId={sessionId} />}
      <Composer
        group={group}
        sessionId={sessionId}
        running={running}
        lookOf={lookOf}
        archived={archived}
        autoFocus={newSessionPending}
      />
    </>
  );
}
