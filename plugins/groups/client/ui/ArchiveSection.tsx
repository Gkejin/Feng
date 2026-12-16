/**
 * 左栏底部「已归档 · N 个」（走查 12、72、7）：删除统一先进这里，「最近删除」不再单列。
 * 展开后能打开、恢复、永久删除；「选择」进勾选模式批量恢复或永久删除。
 * 永久删除只在这里能做，先在原地问一句（不弹系统框），焦点落到「先不删」。
 * 不常驻任何保留期、清空之类的说明字。
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { FoldToggle, type SessionView } from '@host';

/** 展开后先列几条，多的收进「其余」。 */
const ARCHIVE_VISIBLE = 30;

export interface ArchiveSectionProps {
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly sessions: readonly SessionView[];
  /** 正在办的一句（批量恢复、永久删除）；空串是没在办。 */
  readonly busy: string;
  /** 要永久删的那批，等你确认；null 是没在问。 */
  readonly confirming: readonly SessionView[] | null;
  readonly onConfirmPurge: () => void;
  readonly onCancelPurge: () => void;
  readonly onRestore: (sessions: readonly SessionView[]) => void;
  readonly onAskPurge: (sessions: readonly SessionView[]) => void;
  /** 画一行：勾选模式下给 pick。 */
  readonly renderRow: (
    session: SessionView,
    pick: { readonly checked: boolean; readonly onToggle: () => void } | undefined,
  ) => ReactNode;
}

export function ArchiveSection({
  open,
  onToggle,
  sessions,
  busy,
  confirming,
  onConfirmPurge,
  onCancelPurge,
  onRestore,
  onAskPurge,
  renderRow,
}: ArchiveSectionProps) {
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [showAll, setShowAll] = useState(false);
  const keepRef = useRef<HTMLButtonElement>(null);

  // 收起时退出勾选，免得下次展开还勾着上回那批。
  useEffect(() => {
    if (!open) {
      setSelecting(false);
      setPicked(new Set());
    }
  }, [open]);

  // 问「永久删除？」时焦点去「先不删」：误按回车也删不掉。
  useEffect(() => {
    if (confirming !== null) keepRef.current?.focus();
  }, [confirming]);

  const pickedHere = sessions.filter((session) => picked.has(session.id));
  const shown = showAll || selecting ? sessions : sessions.slice(0, ARCHIVE_VISIBLE);
  const stop = (): void => {
    setSelecting(false);
    setPicked(new Set());
  };
  const toggle = (id: string): void =>
    setPicked((before) => {
      const next = new Set(before);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <section className="side-group side-archive" aria-label="已归档">
      <FoldToggle
        className="side-fold"
        open={open}
        onToggle={onToggle}
        label="已归档"
        count={sessions.length}
        aria-controls="side-archive"
      />
      {open && (
        <div id="side-archive">
          {sessions.length === 0 ? (
            <p className="side-empty">会话归档后在这里，能恢复，也能永久删除</p>
          ) : confirming !== null ? (
            <div className="archive-confirm" role="alertdialog" aria-label="永久删除">
              <p className="archive-confirm-text">
                {confirming.length === 1
                  ? `永久删除「${confirming[0]?.title ?? ''}」？连同里面的消息一起删，删了找不回。`
                  : `永久删除这 ${confirming.length} 个会话？连同里面的消息一起删，删了找不回。`}
              </p>
              <div className="archive-confirm-actions">
                <button ref={keepRef} type="button" className="btn" onClick={onCancelPurge}>
                  先不删
                </button>
                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={() => {
                    onConfirmPurge();
                    stop();
                  }}
                >
                  永久删除
                </button>
              </div>
            </div>
          ) : busy !== '' ? (
            <p className="side-tools" role="status">
              {busy}
            </p>
          ) : selecting ? (
            <div className="side-tools" role="group" aria-label="勾选已归档的会话">
              <span className="side-tools-count">已选 {pickedHere.length} 个</span>
              <button
                type="button"
                className="link-btn"
                onClick={() =>
                  setPicked(
                    pickedHere.length === sessions.length
                      ? new Set()
                      : new Set(sessions.map((session) => session.id)),
                  )
                }
              >
                {pickedHere.length === sessions.length ? '全不选' : '全选'}
              </button>
              <button
                type="button"
                className="link-btn"
                disabled={pickedHere.length === 0}
                onClick={() => {
                  onRestore(pickedHere);
                  stop();
                }}
              >
                恢复
              </button>
              <button
                type="button"
                className="link-btn menu-danger"
                disabled={pickedHere.length === 0}
                onClick={() => onAskPurge(pickedHere)}
              >
                永久删除
              </button>
              <button type="button" className="link-btn" onClick={stop}>
                取消
              </button>
            </div>
          ) : (
            <div className="side-tools">
              <button
                type="button"
                className="link-btn"
                onClick={() => {
                  setSelecting(true);
                  setPicked(new Set());
                }}
              >
                选择
              </button>
            </div>
          )}
          {sessions.length > 0 && (
            <ul className="session-list" aria-label="已归档的会话">
              {shown.map((session) =>
                renderRow(
                  session,
                  selecting
                    ? { checked: picked.has(session.id), onToggle: () => toggle(session.id) }
                    : undefined,
                ),
              )}
              {!selecting && sessions.length > ARCHIVE_VISIBLE && (
                <li>
                  <FoldToggle
                    className="side-more"
                    open={showAll}
                    onToggle={() => setShowAll(!showAll)}
                    label={showAll ? '收起' : '其余已归档'}
                    count={showAll ? undefined : sessions.length - ARCHIVE_VISIBLE}
                  />
                </li>
              )}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
