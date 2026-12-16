import { useId, useRef, useState } from 'react';
import {
  FoldToggle,
  Icon,
  splitAttachments,
  withAttachments,
  type QueuedMessage,
  messageOf,
} from '@host';
import { useWorkspace, useWorkspaceService } from './workspace';

const NO_QUEUE: readonly QueuedMessage[] = [];
const SHOWN = 3;

/** 排着的话只露正文和附件名，不露整段位置标记。 */
export function queuedText(text: string): string {
  const { body, files } = splitAttachments(text);
  if (files.length === 0) {
    return body;
  }
  const names = files.map((file) => file.name).join('、');
  return body === '' ? '附件：' + names : body + '（附件：' + names + '）';
}

/**
 * 排队条（规格 01 第 86 行）：有成员在回话时回车发的话排在输入框上方，这个对话里的成员都回完了按顺序自动发。
 * 每句能拖动或 Alt+上下键调先后，能下一步就发、改、删；多于 3 句时其余收进「还有 N 条」。
 * 成员这一轮停下了（你点了停止，或者风重启过）就没人来取：标题改说「还没发」，按钮改叫「现在发」。
 */
export function QueueBar({ sessionId }: { sessionId: string }) {
  const ws = useWorkspaceService();
  const queue = useWorkspace((store) => store.queues[sessionId] ?? NO_QUEUE);
  // 还有能接话的成员在回话，排着的话才算「等发」；全群暂停、被暂停的成员接不了话，
  // 和后端 enqueue 的「能接话的成员」同一个口径（t1013 之后在回话按会话清）。
  const waiting = useWorkspace((store) => {
    if (store.allPaused) return false;
    const live = store.running[sessionId];
    return live?.some((memberId) => !(memberId in store.memberPauses)) === true;
  });
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState('');
  const [draft, setDraft] = useState('');
  const [dragged, setDragged] = useState('');
  const [failure, setFailure] = useState<{ message: string; retry: () => void } | null>(null);
  // 失焦也会存：Esc 先把它清掉，存的时候认它，免得放弃的改动又被失焦存进去
  const editingRef = useRef('');
  // 每句后面三个按钮同名：读屏靠 aria-describedby 指到这句的正文，分清是对哪句
  const baseId = useId();
  // t1013 之后后端只在会话有消息、真有排着的话时才推 queue：这里也只在真有没发出去的话时出现。
  if (queue.length === 0) {
    return null;
  }

  // doing 是这一步要做的事，报错写成「没能<doing>：原因」，旁边给「重试」
  const run = (doing: string, action: () => Promise<void>): void => {
    setFailure(null);
    action().catch((error: unknown) => {
      setFailure({
        message: `没能${doing}：${messageOf(error)}`,
        retry: () => run(doing, action),
      });
    });
  };
  const move = (id: string, to: number): void => {
    if (to >= 0 && to < queue.length) {
      run('挪这句的位置', () => ws.moveQueued(sessionId, id, to));
    }
  };
  const startEdit = (item: QueuedMessage): void => {
    editingRef.current = item.id;
    setEditing(item.id);
    setDraft(splitAttachments(item.text).body);
  };
  const stopEdit = (): void => {
    editingRef.current = '';
    setEditing('');
  };
  // 删空了等于不改；附件原样留着
  const saveEdit = (item: QueuedMessage): void => {
    if (editingRef.current !== item.id) {
      return;
    }
    stopEdit();
    const { body, files } = splitAttachments(item.text);
    if (draft.trim() !== '' && draft !== body) {
      run('改这句', () => ws.editQueued(sessionId, item.id, withAttachments(draft, files)));
    }
  };
  const shown = open ? queue : queue.slice(0, SHOWN);
  return (
    <div className="queue-bar" data-kind="queue">
      <p className="queue-title">
        {waiting
          ? `排队等发 ${queue.length} 条`
          : `${queue.length} 条还没发：成员这一轮停下了，不会自己发`}
      </p>
      <ul aria-label="排队等发">
        {shown.map((item, index) => (
          <li
            key={item.id}
            className={dragged === item.id ? 'queue-item is-dragging' : 'queue-item'}
            draggable={editing !== item.id}
            onDragStart={(event) => {
              event.dataTransfer.effectAllowed = 'move';
              setDragged(item.id);
            }}
            onDragEnd={() => setDragged('')}
            onDragOver={(event) => {
              if (dragged !== '') event.preventDefault();
            }}
            onDrop={(event) => {
              event.preventDefault();
              if (dragged !== '' && dragged !== item.id) move(dragged, index);
              setDragged('');
            }}
            onKeyDown={(event) => {
              if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
              event.preventDefault();
              move(item.id, index + (event.key === 'ArrowUp' ? -1 : 1));
            }}
          >
            <span className="queue-grip" title="拖动或 Alt+上下键调先后" aria-hidden="true">
              <Icon name="grip" small />
            </span>
            {editing === item.id ? (
              <input
                className="field-input queue-input"
                aria-label="改这句"
                value={draft}
                autoFocus
                onChange={(event) => setDraft(event.target.value)}
                onBlur={() => saveEdit(item)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    saveEdit(item);
                  } else if (event.key === 'Escape') {
                    // 只撤这次修改：标记这次 Esc 用掉了，别的层不跟着关
                    event.preventDefault();
                    stopEdit();
                  }
                }}
              />
            ) : (
              <span className="queue-text" id={baseId + item.id} title={queuedText(item.text)}>
                {queuedText(item.text)}
              </span>
            )}
            <button
              type="button"
              className="link-btn"
              aria-describedby={baseId + item.id}
              onClick={() => run('发这句', () => ws.sendQueued(sessionId, item.id))}
            >
              {waiting ? '下一步就发' : '现在发'}
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-label="改这句"
              aria-describedby={baseId + item.id}
              title="改这句"
              onClick={() => startEdit(item)}
            >
              <Icon name="pencil" small />
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-label="删这句"
              aria-describedby={baseId + item.id}
              title="删这句"
              onClick={() => run('删这句', () => ws.removeQueued(sessionId, item.id))}
            >
              <Icon name="trash" small />
            </button>
          </li>
        ))}
      </ul>
      {queue.length > SHOWN && (
        <FoldToggle
          className="queue-more"
          open={open}
          onToggle={() => setOpen(!open)}
          label={open ? '收起' : '其余'}
          count={open ? undefined : queue.length - SHOWN}
          unit="条"
        />
      )}
      {failure !== null && (
        <p className="queue-error" role="alert">
          {failure.message}{' '}
          <button type="button" className="link-btn" onClick={failure.retry}>
            重试
          </button>
        </p>
      )}
    </div>
  );
}
