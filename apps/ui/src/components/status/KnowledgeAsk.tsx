import { useState, type FormEvent } from 'react';
import { CHAT_COMPOSER, useService } from '../../host';

/** 知识中心的问答：本机按问题找出最相关的几段原文，再交给管家按这几段回答。 */

export interface Passage {
  readonly path: string;
  readonly title: string;
  readonly heading: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly text: string;
  readonly score: number;
  readonly matched: readonly string[];
}

type FileAction = 'open' | 'reveal';

export type SemanticStatus =
  | { readonly state: 'off' }
  | { readonly state: 'ready'; readonly total: number }
  | { readonly state: 'indexing'; readonly done: number; readonly total: number }
  | { readonly state: 'failed'; readonly reason: string };

/** 这次按意思找用没用上，一句话告诉用户。 */
export function semanticNote(status: SemanticStatus | null): string {
  if (status === null || status.state === 'off') {
    return '现在只按字面找。想按意思找，到设置的「模型服务」里选一个嵌入模型。';
  }
  if (status.state === 'ready') return `按字面和按意思一起找的（${status.total} 段笔记都算好了）。`;
  if (status.state === 'indexing') {
    return `正在给笔记算「意思」（${status.done}/${status.total} 段），这次先用已经算好的部分。`;
  }
  return `这次没用上按意思找：${status.reason}`;
}

/** 一段的出处写法：笔记标题、小标题、行号，回答里每句都按这个标。 */
export function passageSource(passage: Passage): string {
  const heading = passage.heading === '' ? '' : ` · ${passage.heading}`;
  const lines =
    passage.startLine === passage.endLine
      ? `第 ${passage.startLine} 行`
      : `第 ${passage.startLine}–${passage.endLine} 行`;
  return `${passage.title}${heading} · ${lines}`;
}

/** 交给管家的那段话：问题、要求、几段原文带出处；管家只按这几段答，答不了就直说。 */
export function butlerPrompt(question: string, passages: readonly Passage[]): string {
  const blocks = passages.map(
    (passage, index) =>
      `【${index + 1}】${passageSource(passage)}\n文件：${passage.path}\n${passage.text}`,
  );
  return [
    `请只根据下面几段原文回答：${question}`,
    '每句后面用【序号】标出处；原文里没有的就直说没找到，不要补充原文以外的内容。',
    '',
    ...blocks,
  ].join('\n');
}

export function KnowledgeAsk({
  directory,
  onFileAction,
  onNavigate,
}: {
  readonly directory: string;
  readonly onFileAction: (path: string, action: FileAction, done: string) => Promise<void>;
  /** 跳到管家对话后关掉知识中心，免得对话框挡住输入框。 */
  readonly onNavigate?: () => void;
}) {
  const composer = useService(CHAT_COMPOSER);
  const [question, setQuestion] = useState('');
  const [asked, setAsked] = useState('');
  const [passages, setPassages] = useState<readonly Passage[] | null>(null);
  const [semantic, setSemantic] = useState<SemanticStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function search(event: FormEvent): Promise<void> {
    event.preventDefault();
    const text = question.trim();
    if (text === '' || directory === '') return;
    setBusy(true);
    setMessage('');
    try {
      const found = await window.fengApp.knowledgePassagesCommand({
        directory,
        question: text,
        limit: 5,
      });
      setPassages(found.passages);
      setSemantic(found.semantic);
      setAsked(text);
    } catch {
      setPassages(null);
      setMessage('没找成：先点「笔记网络」里的「重新关联」扫一遍目录，再来问');
    } finally {
      setBusy(false);
    }
  }

  const askButler = (): void => {
    if (passages === null || passages.length === 0) return;
    if (composer?.askButler(butlerPrompt(asked, passages)) === true) {
      onNavigate?.();
      return;
    }
    setMessage('还没有管家对话：先建一个有「风」的群，再来点这里');
  };

  const remember = (): void => {
    if (passages === null || passages.length === 0) return;
    window.dispatchEvent(
      new CustomEvent('feng-memory-draft', {
        detail: { text: butlerPrompt(asked, passages).slice(0, 4000), label: asked.slice(0, 24) },
      }),
    );
    setMessage('已放进记忆草稿，到记忆管理里确认后保存');
  };

  const copyTask = async (): Promise<void> => {
    if (passages === null || passages.length === 0) return;
    try {
      await navigator.clipboard.writeText(`# ${asked}\n\n${butlerPrompt(asked, passages)}`);
      setMessage('任务卡已复制，粘贴到主会话对话即可发布');
    } catch {
      setMessage('复制失败，请手动选中原文');
    }
  };

  return (
    <div className="knowledge-ask">
      <form className="knowledge-actions" onSubmit={(event) => void search(event)}>
        <input
          className="settings-control"
          aria-label="问题"
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          placeholder="想查什么，直接问"
        />
        <button className="ctl" type="submit" disabled={busy || question.trim() === ''}>
          {busy ? '正在找…' : '找原文'}
        </button>
      </form>
      <p className="knowledge-hint">
        先找出最相关的几段原文，再交给管家按这几段回答；原文一个字都不改。
      </p>
      {passages === null ? null : (
        <p className="knowledge-hint" data-testid="knowledge-semantic-note">
          {semanticNote(semantic)}
        </p>
      )}
      {passages === null ? null : passages.length === 0 ? (
        <p className="knowledge-hint">没找到相关的段落，换个说法再问。</p>
      ) : (
        <>
          <ol className="knowledge-passages" aria-label="找到的原文">
            {passages.map((passage) => (
              <li key={`${passage.path}:${passage.startLine}`}>
                <strong>{passageSource(passage)}</strong>
                <span className="knowledge-passage-meta">
                  {passage.matched.length > 0
                    ? `命中：${passage.matched.join('、')}`
                    : '按意思找到的'}
                </span>
                <p className="knowledge-excerpt">{passage.text.slice(0, 240)}</p>
                <div className="knowledge-actions">
                  <button
                    className="ctl"
                    type="button"
                    onClick={() =>
                      void onFileAction(passage.path, 'open', `已打开「${passage.title}」`)
                    }
                  >
                    打开原文
                  </button>
                  <button
                    className="ctl"
                    type="button"
                    onClick={() => void onFileAction(passage.path, 'reveal', '已在文件夹中显示')}
                  >
                    在文件夹中显示
                  </button>
                </div>
              </li>
            ))}
          </ol>
          <div className="knowledge-actions">
            <button className="ctl" type="button" onClick={askButler}>
              交给管家回答
            </button>
            <button className="ctl" type="button" onClick={remember}>
              存进记忆
            </button>
            <button className="ctl" type="button" onClick={() => void copyTask()}>
              复制为任务
            </button>
          </div>
        </>
      )}
      {message !== '' ? (
        <p className="knowledge-notice" role="status">
          {message}
        </p>
      ) : null}
    </div>
  );
}
