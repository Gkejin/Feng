import { Dialog, DialogCloseX, messageOf } from '@host';
import { parseMemberFengStateEvent } from '@feng/contracts';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  changedStamp,
  changeText,
  FENG_PROMPT_TABS,
  FENG_RULES_MEMORY_HASH,
  fengRulesEntry,
  fengRulesFrom,
  lineChange,
  lineDiff,
  MINE_SECTION,
  mergedRules,
  normalizeRules,
  sectionView,
  type FengRulesState,
} from './feng-rules';
import './feng-rules.css';

type Ready = Extract<FengRulesState, { kind: 'ready' }>;
type Write = (payload: Record<string, unknown>) => Promise<string>;

/**
 * 这份组件也经 @host 给记忆插件用，插件那份类型检查看不到外壳的全局声明，所以只按用到的几个口子写形状。
 */
interface FengPromptApi {
  memberFengCommand(payload: Record<string, unknown>): Promise<unknown>;
  onPluginEvent(callback: (event: unknown) => void): () => void;
  getSettings(): Promise<{ readonly values: Readonly<Record<string, unknown>> }>;
  onSettingsChange(callback: () => void): () => void;
}

function fengApi(): FengPromptApi {
  return (window as unknown as { fengApp: FengPromptApi }).fengApp;
}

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
    const api = fengApi();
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
        fengApi()
          .memberFengCommand(payload)
          .catch((error: unknown) => {
            waiters.current = waiters.current.filter((waiter) => waiter !== resolve);
            resolve(messageOf(error));
          });
      }),
    [],
  );

  return { state, write };
}

/** 记忆管理插件关没关：照设置的 plugins.disabled 定，设置变了跟着变（读法同 FengMagpie）。 */
function useEntry(): 'memory' | 'inline' {
  const [entry, setEntry] = useState<'memory' | 'inline'>('memory');
  useEffect(() => {
    const api = fengApi();
    const read = (): void => {
      void api
        .getSettings()
        .then((view) => setEntry(fengRulesEntry(view.values['plugins.disabled'])))
        .catch(() => undefined);
    };
    read();
    return api.onSettingsChange(() => read());
  }, []);
  return entry;
}

/**
 * 设置「成员 > 风」那一行：风的系统提示词搬进了记忆管理（记忆页参考包第 5 节），这里只留一句和「去记忆管理」。
 * 点了经记忆页的深链打开记忆页、选中「派活固定规矩」；设置搜「系统提示词」「风的规矩」照旧落到这一行。
 * 记忆管理插件关着时深链没人接，按钮改叫「看和改」，在设置里弹出同一块，不替用户打开插件。
 */
export function FengRules({ highlighted }: { readonly highlighted: boolean }) {
  const labelId = useId();
  const entry = useEntry();
  const [open, setOpen] = useState(false);
  return (
    <div
      className={'settings-group-row settings-field' + (highlighted ? ' is-flash' : '')}
      data-settings-key="dispatch.feng.rules"
      data-entry={entry}
    >
      <div className="settings-field-text">
        <span className="settings-field-label" id={labelId}>
          风的系统提示词在记忆管理里看和改
        </span>
        {entry === 'inline' ? (
          <p className="settings-field-description">记忆管理插件关着，在这里看和改</p>
        ) : null}
      </div>
      <div className="settings-field-control">
        <button
          type="button"
          className="btn"
          aria-describedby={labelId}
          data-testid="feng-rules-to-memory"
          onClick={() => {
            if (entry === 'inline') {
              setOpen(true);
              return;
            }
            window.location.hash = FENG_RULES_MEMORY_HASH;
          }}
        >
          {entry === 'inline' ? '看和改' : '去记忆管理'}
        </button>
      </div>
      {open ? <FengPromptDialog onClose={() => setOpen(false)} /> : null}
    </div>
  );
}

/** 记忆管理插件关着时的弹窗：上面一排切三段和预览整份，下面是记忆页里同一块，先开「派活固定规矩」。 */
function FengPromptDialog({ onClose }: { readonly onClose: () => void }) {
  const [section, setSection] = useState(MINE_SECTION);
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
          // 光标交给编辑块自己落在「你加的规矩」末尾，弹窗不抢
          onOpenAutoFocus={(event) => event.preventDefault()}
        >
          <Dialog.Title className="dialog-title">风的系统提示词</Dialog.Title>
          <DialogCloseX />
          <div className="feng-prompt-tabs" role="group" aria-label="看哪一段">
            {FENG_PROMPT_TABS.map((tab) => (
              <button
                key={tab.section}
                type="button"
                className="link-btn"
                aria-pressed={section === tab.section}
                onClick={() => setSection(tab.section)}
              >
                {tab.label}
              </button>
            ))}
          </div>
          <FengPromptPane key={section} section={section} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/**
 * 记忆页右边打开风系统提示词的一段（宿主组件，经 @host 给记忆插件用）：
 * 「派活固定规矩」能改，做法和原来设置里的对话框一样（和默认比、恢复默认、回到上一版）；别的段只读；
 * section 是「整份」时就地给风新开对话时的整份（含技能索引）。读写照旧走 memberFengCommand。
 */
export function FengPromptPane({ section }: { readonly section: string }) {
  const { state, write } = useFengRules();
  if (state.kind === 'loading') {
    return (
      <div className="feng-prompt-pane" data-testid="feng-prompt-pane">
        <p className="feng-rules-note">正在读风的系统提示词…</p>
      </div>
    );
  }
  if (state.kind === 'failed') {
    return (
      <div className="feng-prompt-pane" data-testid="feng-prompt-pane">
        <p className="feng-rules-status is-error" role="alert">
          风的规矩现在读不到：{state.reason}
        </p>
      </div>
    );
  }
  const view = sectionView(state, section);
  return (
    <div className="feng-prompt-pane" data-testid="feng-prompt-pane" data-section={section}>
      {view.kind === 'mine' ? <FengRulesEditor ready={state} write={write} /> : null}
      {view.kind === 'builtIn' ? (
        <section className="feng-rules-block">
          <h3 className="feng-rules-heading">内置规矩（改不了）</h3>
          {view.note === '' ? null : <p className="feng-rules-note">{view.note}</p>}
          <pre className="feng-rules-preview is-full" tabIndex={0}>
            {view.text}
          </pre>
        </section>
      ) : null}
      {view.kind === 'preview' ? (
        <section className="feng-rules-block">
          <h3 className="feng-rules-heading">最后发给风的样子</h3>
          <pre
            className="feng-rules-preview is-full"
            tabIndex={0}
            data-testid="feng-prompt-preview"
          >
            {view.text}
          </pre>
        </section>
      ) : null}
      {view.kind === 'unknown' ? (
        <p className="feng-rules-status is-error" role="alert">
          风的规矩里没有这一段，重启风试试
        </p>
      ) : null}
    </div>
  );
}

/**
 * 「派活固定规矩」的编辑块：原来设置里对话框的那一套搬到记忆页右边。
 * 从现在存着的那版起改；存好、回到上一版、别处改了以后，手上没改过的稿子跟着换成新的，改过的不动。
 */
function FengRulesEditor({ ready, write }: { readonly ready: Ready; readonly write: Write }) {
  const saved = ready.mine.text;
  const [draft, setDraft] = useState(saved);
  const [from, setFrom] = useState(saved);
  const [diffOpen, setDiffOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [problem, setProblem] = useState('');
  const [restoreProblem, setRestoreProblem] = useState('');
  const editorRef = useRef<HTMLTextAreaElement | null>(null);
  const ids = useId();

  if (from !== saved) {
    setFrom(saved);
    if (normalizeRules(draft) === normalizeRules(from)) setDraft(saved);
  }

  // 一打开就落在「你加的规矩」末尾，接着往下写
  useEffect(() => {
    const editor = editorRef.current;
    if (editor === null) return;
    editor.focus();
    editor.setSelectionRange(editor.value.length, editor.value.length);
  }, []);

  const base = ready.mine.defaultText;
  const differs = base !== undefined && normalizeRules(draft) !== normalizeRules(base);
  const dirty = normalizeRules(draft) !== normalizeRules(saved);
  const change = useMemo(() => lineChange(saved, draft), [saved, draft]);
  const diff = useMemo(
    () => (diffOpen && base !== undefined && differs ? lineDiff(base, draft) : []),
    [diffOpen, base, differs, draft],
  );
  const merged = useMemo(
    () => mergedRules(ready.order, ready.mine.name, draft, ready.skillIndex),
    [ready.order, ready.mine.name, draft, ready.skillIndex],
  );
  const previous = ready.mine.previous;
  const stamp = previous === undefined ? '' : changedStamp(previous.replacedAt);

  function edit(text: string): void {
    setDraft(text);
    setProblem('');
  }

  async function save(): Promise<void> {
    if (!dirty) return;
    setSaving(true);
    setProblem('');
    const result = await write({
      op: 'set',
      section: ready.mine.name,
      text: draft,
      baseDigest: ready.mine.digest,
    });
    setSaving(false);
    // 稿子留着不丢，按原因改好再存
    if (result !== '') setProblem(result);
  }

  async function restore(): Promise<void> {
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
    <>
      <section className="feng-rules-block feng-rules-mine">
        <div className="feng-rules-head">
          <label className="feng-rules-heading" htmlFor={`${ids}-mine`}>
            你加的规矩
          </label>
          <span className="feng-rules-actions">
            {stamp === '' ? null : (
              <span className="settings-feng-rules-changed">
                {stamp} 改过
                <button
                  type="button"
                  className="link-btn"
                  disabled={restoring}
                  onClick={() => void restore()}
                >
                  {restoring ? '正在回退…' : '回到上一版'}
                </button>
              </span>
            )}
            {base !== undefined && differs ? (
              <>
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
              </>
            ) : null}
          </span>
        </div>
        {restoreProblem === '' ? null : (
          <p className="feng-rules-status is-error" role="alert">
            没能回到上一版：{restoreProblem}
          </p>
        )}
        {ready.mine.note === undefined || ready.mine.note === '' ? null : (
          <p className="feng-rules-note">{ready.mine.note}</p>
        )}
        <textarea
          ref={editorRef}
          id={`${ids}-mine`}
          className="feng-rules-editor"
          value={draft}
          spellCheck={false}
          data-testid="feng-rules-editor"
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
        <button type="button" className="btn" disabled={!dirty} onClick={() => edit(saved)}>
          先不改
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={saving || !dirty}
          data-testid="feng-rules-save"
          onClick={() => void save()}
        >
          存好
        </button>
      </footer>
    </>
  );
}
