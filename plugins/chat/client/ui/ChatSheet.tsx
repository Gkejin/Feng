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
import { Composer } from './Composer';
import { SelectionMenu } from './SelectionMenu';
import { AsideButton, ExportButton, ForkSource, SessionNotice } from './SessionTools';
import { sheetMetaTier, shortMembersLabel, type SheetMetaTier } from './sheet-meta';
import { Timeline } from './Timeline';
import { useWorkspace, useWorkspaceService } from './workspace';

const NO_MEMBERS: readonly string[] = [];

/** 中栏那张纸：群名和成员、时间线、输入框。没有群时整张纸只给一个动作：建一个群。 */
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

  // 副行三段：话题、成员、状态；状态永不截，先收成员名，最后才让话题出省略号。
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
  }, [title, memberNames, liveText]);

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
              <h2 className="sheet-empty-title">还没有帮手小组</h2>
              <p className="flow-hint">
                新建一个帮手小组，把要一起干活的成员拉进来，就能在这里跟他们说话。
              </p>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => host.commands.run('groups.newGroup')}
              >
                <Icon name="plus" small />
                新建帮手小组
              </button>
            </>
          ) : (
            <p className="flow-hint">正在读取帮手小组…</p>
          )}
        </div>
      </>
    );
  }

  return (
    <>
      <header className="sheet-head">
        <div className="sheet-heading">
          <h2 className="sheet-title" title={group.name}>
            {group.name}
          </h2>
          <span className="sheet-meta" ref={metaRef}>
            {title !== '' && (
              <>
                <span className="meta-topic" title={title}>
                  {title}
                </span>
                {(memberNames !== '' || liveText !== '') && (
                  <span className="meta-sep" aria-hidden="true">
                    {' · '}
                  </span>
                )}
              </>
            )}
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
            {[title, memberNames, liveText].filter((part) => part !== '').join(' · ')}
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
            aria-label="小组设置"
            title="小组设置"
            onClick={() => host.commands.run('groups.openSettings')}
          >
            <Icon name="users" />
          </button>
        </div>
      </header>
      <ForkSource sessionId={sessionId} />
      <SessionNotice />
      {/* 群里没成员时，新对话也先说缺成员：不然发不出去却看不到原因 */}
      {group.members.length === 0 && (sessionId === '' || newSessionPending) ? (
        <div className="sheet-empty">
          <h2 className="sheet-empty-title">这个帮手小组还没有成员</h2>
          <p className="flow-hint">把要一起干活的成员拉进来，就能在这里跟他们说话。</p>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => host.commands.run('groups.openSettings')}
          >
            <Icon name="users" small />
            去加成员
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
            <p className="flow-empty-title">这个帮手小组还没有消息</p>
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
