import { useState } from 'react';
import { Icon, messageOf, Popover, useHost, useStore } from '@host';
import { exportCurrent, clearNotice, sessionTools, setAsideOpen } from './session-tools';
import { useWorkspace, useWorkspaceService } from './workspace';

/** 旁问：问一句，不写进这个会话。会分出一个新会话去问，带上这里到现在的对话。 */
export function AsideButton({ sessionId }: { sessionId: string }) {
  const ws = useWorkspaceService();
  const open = useStore(sessionTools, (state) => state.asideOpen);
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const disabled = sessionId === '';

  async function submit(): Promise<void> {
    const text = question.trim();
    if (text === '' || busy) return;
    setBusy(true);
    setError('');
    try {
      if (await ws.askAside(sessionId, text)) {
        setQuestion('');
        setAsideOpen(false);
      }
    } catch (failure: unknown) {
      setError(`没问出去：${messageOf(failure)}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Popover.Root open={open && !disabled} onOpenChange={setAsideOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className="icon-btn"
          aria-label="顺便问一句"
          title="顺便问一句"
          disabled={disabled}
        >
          <Icon name="ask" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="popover aside-popover"
          side="bottom"
          align="end"
          sideOffset={8}
          collisionPadding={16}
        >
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <label className="aside-label" htmlFor="aside-question">
              问一句，不写进这个会话
            </label>
            <input
              id="aside-question"
              className="field-input"
              autoFocus
              value={question}
              placeholder="@ 一个成员，或直接问"
              onChange={(event) => setQuestion(event.target.value)}
            />
            <p className="aside-hint">会分出一个新会话去问，带上这里到现在的对话；这个会话不动。</p>
            {error !== '' && (
              <p className="aside-error" role="alert">
                {error}
              </p>
            )}
            <div className="aside-actions">
              <button
                type="submit"
                className="btn btn-primary"
                aria-disabled={question.trim() === '' || busy}
              >
                去问
              </button>
            </div>
          </form>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** 导出：这个会话存成 Markdown，存到哪在另存为里选。 */
export function ExportButton({ sessionId }: { sessionId: string }) {
  return (
    <button
      type="button"
      className="icon-btn"
      aria-label="导出这个会话"
      title="导出这个会话"
      disabled={sessionId === ''}
      onClick={() => void exportCurrent(sessionId)}
    >
      <Icon name="export" />
    </button>
  );
}

/** 分出来的会话在头下面写一行从哪分出来的，点得回去。 */
export function ForkSource({ sessionId }: { sessionId: string }) {
  const host = useHost();
  const source = useWorkspace((store) => {
    const session = store.sessions.find((item) => item.id === sessionId);
    const from = session?.sourceSessionId;
    return from === undefined ? null : (store.sessions.find((item) => item.id === from) ?? null);
  });
  if (source === null) return null;
  return (
    <p className="sheet-fork">
      从「{source.title}」分出来的{' '}
      <button
        type="button"
        className="link-btn"
        onClick={() => host.navigation.request('session', { sessionId: source.id })}
      >
        回到那里
      </button>
    </p>
  );
}

/** 刚做完的那件事的结果：导出存到哪、没成为什么。 */
export function SessionNotice() {
  const notice = useStore(sessionTools, (state) => state.notice);
  if (notice === null) return null;
  return (
    <p
      className={notice.kind === 'error' ? 'sheet-notice is-error' : 'sheet-notice'}
      role={notice.kind === 'error' ? 'alert' : 'status'}
    >
      {notice.text}{' '}
      <button type="button" className="link-btn" onClick={clearNotice}>
        知道了
      </button>
    </p>
  );
}
