import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useHost } from '@host';
import { publishTask, titleProblem } from './new-task';

/**
 * 新任务：在任务中心顶上就地展开，不开弹窗。第一屏只有一句标题，补充说明可选；
 * 步骤、验收、写范围由主助手补全。回车发出，发完清空、留在原处好接着写下一件；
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
  readonly onCreated: (id: string) => void;
}) {
  const host = useHost();
  const titleRef = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState('');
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
      setProblem(`没发出去：${result.reason}`);
      return;
    }
    setSent(`已发「${title.trim()}」，主助手补全后派出`);
    onDraft({ title: '', goal: '' });
    titleRef.current?.focus();
    if (result.id !== '') onCreated(result.id);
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
  return (
    <form
      className="center-compose"
      aria-label="新任务"
      onSubmit={(event) => {
        event.preventDefault();
        if (!sending) void submit();
      }}
    >
      <p id="center-compose-hint" className="center-compose-hint">
        写一句就能发，主助手会补上步骤和验收再派给成员
      </p>
      <label className="center-compose-field">
        <span>要做什么</span>
        <input
          ref={titleRef}
          value={title}
          placeholder="比如：设置页加一个导出按钮…"
          spellCheck={false}
          aria-invalid={invalid}
          aria-describedby={
            invalid ? 'center-compose-hint center-compose-error' : 'center-compose-hint'
          }
          onChange={(event) => {
            onDraft({ title: event.target.value, goal });
            if (problem !== '') setProblem('');
            if (sent !== '') setSent('');
          }}
          onKeyDown={onKey}
        />
      </label>
      <label className="center-compose-field">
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
        <p id="center-compose-error" className="center-note" role="alert">
          {problem}
        </p>
      )}
      {sent !== '' && (
        <p className="center-compose-sent" role="status">
          {sent}
        </p>
      )}
      <div className="center-compose-actions">
        <button
          type="submit"
          className="center-compose-send"
          aria-busy={sending}
          aria-disabled={sending}
        >
          发出
        </button>
        <button type="button" className="center-pause" onClick={onClose}>
          收起
        </button>
        <span className="center-compose-keys">回车发出 · Esc 收起</span>
      </div>
    </form>
  );
}
