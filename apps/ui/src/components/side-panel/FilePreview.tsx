/**
 * 右栏「文件」下半的只读预览：代码等宽带行号，图片显示原图，二进制和太大的只说一句；能关。
 * 选几行后右键：添加到会话（原文挂成引用）、加评论（挂成回复引用，光标进输入框写评论）、复制这几行；
 * 什么都没选时「添加到会话」挂整个文件。
 */
import { useEffect, useMemo, useState } from 'react';
import { Icon } from '@host';
import {
  WORKSPACE_FILES_OP,
  workspaceReadOf,
  type WorkspaceFilesReply,
  type WorkspaceReadResult,
} from '@feng/contracts';
import { rowsQuote, textRows, type LineSelection } from './diff-rows';
import { LineView } from './LineView';
import { previewNote, truncatedText } from './preview-text';
import { attachmentPath, addPathToSession, addQuoteToSession, useComposer } from './side-workspace';
import type { TreeRoot } from './file-tree';
import { copyText, type MenuItem } from './SideMenu';
import { requestWorkspaceFiles } from './workspace-files-api';

type ReadState =
  | { readonly phase: 'loading' }
  | { readonly phase: 'ready'; readonly result: WorkspaceReadResult }
  | { readonly phase: 'error'; readonly error: string };

export function FilePreview({
  sessionId,
  root,
  path,
  onClose,
  onNotice,
}: {
  sessionId: string;
  root: TreeRoot;
  path: string;
  onClose: () => void;
  /** 送进输入框、复制没成时说一句。 */
  onNotice: (text: string) => void;
}) {
  const composer = useComposer();
  const [state, setState] = useState<ReadState>({ phase: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    setState({ phase: 'loading' });
    void requestWorkspaceFiles(
      WORKSPACE_FILES_OP.read,
      { sessionId, root: root.index, path },
      workspaceReadOf,
    ).then((reply: WorkspaceFilesReply<WorkspaceReadResult>) => {
      if (!live) return;
      setState(
        reply.ok ? { phase: 'ready', result: reply.value } : { phase: 'error', error: reply.error },
      );
    });
    return () => {
      live = false;
    };
  }, [sessionId, root.index, path, attempt]);

  const preview = state.phase === 'ready' ? state.result.preview : null;
  const rows = useMemo(() => (preview?.kind === 'text' ? textRows(preview.text) : []), [preview]);
  const fullPath = attachmentPath(root, path, false);

  const addFile = () => onNotice(addPathToSession(composer, sessionId, root, path, false));
  const copyPath = () => void copyText(fullPath).then(onNotice);

  const menuItems = (selection: LineSelection | null): MenuItem[] => {
    const quote = rowsQuote(path, rows, selection, false);
    if (quote === null) {
      return [
        { id: 'add', label: '添加到会话', run: addFile },
        { id: 'copy-path', label: '复制路径', run: copyPath },
      ];
    }
    return [
      {
        id: 'add',
        label: '添加到会话',
        run: () => onNotice(addQuoteToSession(composer, sessionId, 'add', quote)),
      },
      {
        id: 'comment',
        label: '加评论',
        run: () => onNotice(addQuoteToSession(composer, sessionId, 'reply', quote)),
      },
      { id: 'copy', label: '复制这几行', run: () => void copyText(quote.text).then(onNotice) },
      { id: 'copy-path', label: '复制路径', run: copyPath },
    ];
  };

  let body;
  if (state.phase === 'loading') {
    body = (
      <p className="side-empty" role="status">
        正在读…
      </p>
    );
  } else if (state.phase === 'error') {
    body = (
      <div className="side-files-error" role="alert">
        <p className="side-error">{state.error}</p>
        <button
          type="button"
          className="side-more"
          onClick={() => setAttempt((value) => value + 1)}
        >
          重试
        </button>
      </div>
    );
  } else if (preview?.kind === 'image') {
    body = <img className="side-preview-image" src={preview.dataUrl} alt={path} />;
  } else {
    const note = preview === null ? '' : previewNote(preview, state.result.size);
    body =
      note !== '' ? (
        <p className="side-empty">{note}</p>
      ) : (
        <>
          {preview?.kind === 'text' && preview.truncated ? (
            <p className="side-empty">{truncatedText(preview.limit)}</p>
          ) : null}
          <LineView
            rows={rows}
            label={`${path} 的内容`}
            idPrefix="side-preview"
            diff={false}
            menuItems={menuItems}
            menuLabel={`${path} 的操作`}
          />
        </>
      );
  }

  return (
    <section className="side-preview" aria-label={`预览 ${path}`} data-kind="side-preview">
      <div className="side-preview-head">
        <span className="side-preview-name" tabIndex={0} aria-label={`正在预览 ${fullPath}`}>
          {path}
        </span>
        <button type="button" className="side-icon-btn" aria-label="关闭预览" onClick={onClose}>
          <Icon name="x" small />
        </button>
      </div>
      {body}
    </section>
  );
}
