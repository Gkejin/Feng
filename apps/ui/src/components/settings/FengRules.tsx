import { Dialog, messageOf } from '@host';
import { parseMemberFengStateEvent } from '@feng/contracts';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  changedStamp,
  changeText,
  fengRulesFrom,
  lineChange,
  lineDiff,
  mergedRules,
  normalizeRules,
  type FengRulesState,
} from './feng-rules';
import './feng-rules.css';

type Ready = Extract<FengRulesState, { kind: 'ready' }>;
type Write = (payload: Record<string, unknown>) => Promise<string>;

/** 插件迟迟不回话就算读不到，不让「看和改」一直等。 */
const READ_TIMEOUT_MS = 8_000;

/** 这一项只认系统提示词的四个动作；MCP 服务器的回执归「外部工具」那一项。 */
const PROMPT_OPS: ReadonlySet<string> = new Set(['get', 'set', 'reset', 'restore']);

/**
 * 读写都走风成员插件：命令经 memberFengCommand 发出去，结果从 member-feng/state 事件回来。
 * 写动作按发出的先后排队认回执；回来带 sections 就刷新整块。
 */
function useFengRules(): { readonly state: FengRulesState; readonly write: Write } {
  const [state, setState] = useState<FengRulesState>({ kind: 'loading' });
  const waiters = useRef<((problem: string) => void)[]>([]);

  useEffect(() => {
    const api = window.fengApp;
    const off = api.onPluginEvent((raw) => {
      const event = parseMemberFengStateEvent(raw);
      if (event === null || !PROMPT_OPS.has(event.state.op)) return;
      const { op, sections, preview, error } = event.state;
      if (sections !== undefined) {
        setState(fengRulesFrom(sections, preview));
      } else if (op === 'get' && error !== undefined) {
        setState({ kind: 'failed', reason: error });
      }
      if (op !== 'get') {
        waiters.current.shift()?.(error ?? '');
      }
    });
    const timer = window.setTimeout(() => {
      setState((current) =>
        current.kind === 'loading'
          ? { kind: 'failed', reason: '「风成员」插件没有回话，到设置的「插件」里看看它开着没有' }
          : current,
      );
    }, READ_TIMEOUT_MS);
    api.memberFengCommand({ op: 'get' }).catch((error: unknown) => {
      setState({ kind: 'failed', reason: messageOf(error) });
    });
    return () => {
      window.clearTimeout(timer);
      off();
    };
  }, []);

  const write = useCallback<Write>(
    (payload) =>
      new Promise<string>((resolve) => {
        waiters.current.push(resolve);
        window.fengApp.memberFengCommand(payload).catch((error: unknown) => {
          waiters.current = waiters.current.filter((waiter) => waiter !== resolve);
          resolve(messageOf(error));
        });
      }),
    [],
  );

  return { state, write };
}

/** 成员组风那一块最后一项（规格 07「风的固定规矩」）。 */
export function FengRules({ highlighted }: { readonly highlighted: boolean }) {
  const { state, write } = useFengRules();
  const [open, setOpen] = useState(false);
  const [restoreProblem, setRestoreProblem] = useState('');
  const [restoring, setRestoring] = useState(false);
  const labelId = useId();
  const previous = state.kind === 'ready' ? state.mine.previous : undefined;
  const stamp = previous === undefined ? '' : changedStamp(previous.replacedAt);

  async function restore(ready: Ready): Promise<void> {
    setRestoreProblem('');
    setRestoring(true);
    try {
      setRestoreProblem(
        await write({ op: 'restore', section: ready.mine.name, baseDigest: ready.mine.digest }),
      );
    } finally {
      setRestoring(false);
    }
  }

  return (
    <div
      className={'settings-group-row settings-field' + (highlighted ? ' is-flash' : '')}
      data-settings-key="dispatch.feng.rules"
    >
      <div className="settings-field-text">
        <span className="settings-field-label" id={labelId}>
          固定规矩
        </span>
        <p className="settings-field-description">
          {state.kind === 'failed' ? `风的规矩现在读不到：${state.reason}` : '风每次干活前先读这些'}
        </p>
        {restoreProblem === '' ? null : (
          <p className="settings-field-error" role="alert">
            没能回到上一版：{restoreProblem}
          </p>
        )}
      </div>
      <div className="settings-field-control">
        {state.kind === 'ready' && stamp !== '' ? (
          <span className="settings-feng-rules-changed">
            {stamp} 改过
            <button
              type="button"
              className="link-btn"
              disabled={restoring}
              onClick={() => void restore(state)}
            >
              {restoring ? '正在回退…' : '回到上一版'}
            </button>
          </span>
        ) : null}
        <button
          type="button"
          className="btn"
          aria-describedby={labelId}
          disabled={state.kind !== 'ready'}
          onClick={() => setOpen(true)}
        >
          看和改
        </button>
      </div>
      {open && state.kind === 'ready' ? (
        <FengRulesDialog ready={state} write={write} onClose={() => setOpen(false)} />
      ) : null}
    </div>
  );
}

/** 对话框每次打开都重新挂载：从现在存着的那版起改，上一次没存的稿子不留。 */
function FengRulesDialog({
  ready,
  write,
  onClose,
}: {
  readonly ready: Ready;
  readonly write: Write;
  readonly onClose: () => void;
}) {
  const [draft, setDraft] = useState(ready.mine.text);
  const [diffOpen, setDiffOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  const editorRef = useRef<HTMLTextAreaElement | null>(null);
  const ids = useId();

  const base = ready.mine.defaultText;
  const differs = base !== undefined && normalizeRules(draft) !== normalizeRules(base);
  const change = useMemo(() => lineChange(ready.mine.text, draft), [ready.mine.text, draft]);
  const diff = useMemo(
    () => (diffOpen && base !== undefined && differs ? lineDiff(base, draft) : []),
    [diffOpen, base, differs, draft],
  );
  const merged = useMemo(
    () => mergedRules(ready.order, ready.mine.name, draft, ready.skillIndex),
    [ready.order, ready.mine.name, draft, ready.skillIndex],
  );

  function edit(text: string): void {
    setDraft(text);
    setProblem('');
  }

  async function save(): Promise<void> {
    if (normalizeRules(draft) === normalizeRules(ready.mine.text)) {
      onClose();
      return;
    }
    setSaving(true);
    setProblem('');
    const result = await write({
      op: 'set',
      section: ready.mine.name,
      text: draft,
      baseDigest: ready.mine.digest,
    });
    setSaving(false);
    if (result !== '') {
      // 稿子留着不丢，按原因改好再存
      setProblem(result);
      return;
    }
    onClose();
  }

  return (
    <Dialog.Root
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content
          className="dialog feng-rules-dialog"
          aria-describedby={undefined}
          data-testid="feng-rules-dialog"
          onOpenAutoFocus={(event) => {
            // 一打开就落在「你加的规矩」末尾，接着往下写
            event.preventDefault();
            const editor = editorRef.current;
            if (editor !== null) {
              editor.focus();
              editor.setSelectionRange(editor.value.length, editor.value.length);
            }
          }}
        >
          <Dialog.Title className="dialog-title">风的固定规矩</Dialog.Title>
          <BuiltInRules text={ready.builtIn} headingId={`${ids}-builtin`} />
          <section className="feng-rules-block feng-rules-mine">
            <div className="feng-rules-head">
              <label className="feng-rules-heading" htmlFor={`${ids}-mine`}>
                你加的规矩
              </label>
              {base !== undefined && differs ? (
                <span className="feng-rules-actions">
                  <button
                    type="button"
                    className="link-btn"
                    aria-expanded={diffOpen}
                    onClick={() => setDiffOpen((value) => !value)}
                  >
                    {diffOpen ? '收起比较' : '和默认比'}
                  </button>
                  <button type="button" className="link-btn" onClick={() => edit(base)}>
                    恢复默认
                  </button>
                </span>
              ) : null}
            </div>
            {ready.mine.note === undefined || ready.mine.note === '' ? null : (
              <p className="feng-rules-note">{ready.mine.note}</p>
            )}
            <textarea
              ref={editorRef}
              id={`${ids}-mine`}
              className="feng-rules-editor"
              value={draft}
              spellCheck={false}
              onChange={(event) => edit(event.target.value)}
            />
            {diff.length > 0 ? (
              <ol className="feng-rules-diff" aria-label="和默认比">
                {diff.map((line, index) => (
                  <li key={index} className={'feng-rules-diff-line is-' + line.kind}>
                    <span className="feng-rules-diff-mark" aria-hidden="true">
                      {line.kind === 'added' ? '+' : line.kind === 'removed' ? '−' : ''}
                    </span>
                    {/* 加减号读屏不念：另给一句只念不显示的，听得出这行是加的还是删的。 */}
                    {line.kind === 'added' || line.kind === 'removed' ? (
                      <span className="sr-only">{line.kind === 'added' ? '新增：' : '删去：'}</span>
                    ) : null}
                    <span className="feng-rules-diff-text">{line.text}</span>
                  </li>
                ))}
              </ol>
            ) : null}
          </section>
          <section className="feng-rules-block" aria-labelledby={`${ids}-preview`}>
            <div className="feng-rules-head">
              <h3 className="feng-rules-heading" id={`${ids}-preview`}>
                最后发给风的样子
              </h3>
              <button
                type="button"
                className="link-btn"
                aria-expanded={previewOpen}
                onClick={() => setPreviewOpen((value) => !value)}
              >
                {previewOpen ? '收起' : '展开'}
              </button>
            </div>
            {previewOpen ? (
              <pre className="feng-rules-preview" tabIndex={0}>
                {merged}
              </pre>
            ) : null}
          </section>
          <footer className="dialog-actions feng-rules-foot">
            {problem === '' ? (
              <p className="feng-rules-status">{changeText(change)}</p>
            ) : (
              <p className="feng-rules-status is-error" role="alert">
                没能保存：{problem}
              </p>
            )}
            <button type="button" className="btn" onClick={onClose}>
              先不改
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={saving}
              onClick={() => void save()}
            >
              存好
            </button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** ① 内置规矩：收着只露前 3 行，放不下才给「展开」；宽度一变就重量。 */
function BuiltInRules({ text, headingId }: { readonly text: string; readonly headingId: string }) {
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const ref = useRef<HTMLParagraphElement | null>(null);

  useLayoutEffect(() => {
    const node = ref.current;
    if (node === null || open) return undefined;
    const measure = () => setLong(node.scrollHeight > node.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [open, text]);

  return (
    <section className="feng-rules-block" aria-labelledby={headingId}>
      <div className="feng-rules-head">
        <h3 className="feng-rules-heading" id={headingId}>
          内置规矩（改不了）
        </h3>
        {long || open ? (
          <button
            type="button"
            className="link-btn"
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
          >
            {open ? '收起' : '展开'}
          </button>
        ) : null}
      </div>
      <p
        ref={ref}
        className={'feng-rules-builtin' + (open ? ' is-open' : '')}
        tabIndex={open ? 0 : undefined}
      >
        {text}
      </p>
    </section>
  );
}
