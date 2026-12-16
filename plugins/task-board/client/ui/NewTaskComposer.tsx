import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useHost } from '@host';
import { publishTask, titleProblem } from './new-task';

/**
 * 新任务：在任务中心顶上就地展开，不开弹窗。第一屏只有一句标题，补充说明可选；
 * 步骤、验收、写范围由主会话补全。标题里回车、补充里 Ctrl+回车发出，发出后收起、由上层露出刚发的那件；
 * Esc 或「收起」只收起，写了一半的留着，下次展开还在。
 */
export function NewTaskComposer({
  draft,
  onDraft,
  onClose,
  onCreated,
}: {
  readonly draft: { readonly title: string; readonly goal: string };
  readonly onDraft: (draft: { readonly title: string; readonly goal: string }) => void;
  readonly onClose: () => void;
  /** 发成了：新件的编号（后端没回编号时为空串）和标题。 */
  readonly onCreated: (id: string, title: string) => void;
}) {
  const host = useHost();
  const titleRef = useRef<HTMLInputElement>(null);
  // 提示和报错的 id 每个表单各一份，不写死，免得和页面上别的元素撞名。
  const ids = useId();
  const [problem, setProblem] = useState('');
  const [sending, setSending] = useState(false);
  const { title, goal } = draft;

  useEffect(() => {
    titleRef.current?.focus();
  }, []);

  async function submit(): Promise<void> {
    const issue = titleProblem(title);
    if (issue !== '') {
      setProblem(issue);
      titleRef.current?.focus();
      return;
    }
    setSending(true);
    setProblem('');
    const result = await publishTask(host, title, goal);
    setSending(false);
    if (!result.ok) {
      setProblem(`没能发出这件任务：${result.reason}。写的内容还在，再点「发出」试试`);
      return;
    }
    onDraft({ title: '', goal: '' });
    onCreated(result.id, title.trim());
  }

  function onKey(event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
      return;
    }
    // 输入法选字时的回车是选字，不是发出。
    if (event.nativeEvent.isComposing) return;
    const single = event.currentTarget instanceof HTMLInputElement;
    const send = event.key === 'Enter' && (single || event.ctrlKey || event.metaKey);
    if (send) {
      event.preventDefault();
      if (!sending) void submit();
    }
  }

  const invalid = problem !== '' && titleProblem(title) !== '';
  const hintId = `${ids}-hint`;
  const errorId = `${ids}-error`;
  return (
    <form
      className="tc-compose"
      aria-label="新任务"
      onSubmit={(event) => {
        event.preventDefault();
        if (!sending) void submit();
      }}
    >
      {/* 说明和按键不再挂灰色小字（走查第 81 条）：读屏照念，按键写在按钮的悬停提示里。 */}
      <p id={hintId} className="sr-only">
        写一句就能发，主会话会补上步骤和验收再派给成员
      </p>
      <label className="tc-compose-field">
        <span>要做什么</span>
        <input
          ref={titleRef}
          value={title}
          placeholder="比如：设置页加一个导出按钮…"
          spellCheck={false}
          aria-invalid={invalid}
          aria-describedby={invalid ? `${hintId} ${errorId}` : hintId}
          onChange={(event) => {
            onDraft({ title: event.target.value, goal });
            if (problem !== '') setProblem('');
          }}
          onKeyDown={onKey}
        />
      </label>
      <label className="tc-compose-field">
        <span>补充说明（可选）</span>
        <textarea
          value={goal}
          rows={2}
          placeholder="为什么要做、做成什么样算好…"
          spellCheck={false}
          onChange={(event) => onDraft({ title, goal: event.target.value })}
          onKeyDown={onKey}
        />
      </label>
      {problem !== '' && (
        <p id={errorId} className="tc-note is-warn" role="alert">
          {problem}
        </p>
      )}
      <div className="tc-compose-actions">
        <button
          type="submit"
          className="tc-compose-send"
          aria-busy={sending}
          aria-disabled={sending}
          aria-keyshortcuts="Enter Control+Enter"
          title="回车发出，补充里按 Ctrl + 回车"
        >
          发出
        </button>
        <button
          type="button"
          className="tc-action"
          aria-keyshortcuts="Escape"
          title="Esc"
          onClick={onClose}
        >
          收起
        </button>
      </div>
    </form>
  );
}
