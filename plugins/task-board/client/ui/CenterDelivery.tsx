import { useState } from 'react';
import { Dialog, messageOf, useHost } from '@host';
import type { CenterTaskItem } from './session';
import { deliveryFile, exportHandoff, type DeliveryFileAction } from './handoff';
import { padLatin } from './center-view';

/** 打开、在文件夹里显示没成时各自的说法。 */
const FAILED: Readonly<Record<DeliveryFileAction, string>> = {
  open: '没能打开',
  reveal: '没能在文件夹里显示',
  copyPath: '没能复制位置',
};

/** 交回的内容：程序核过的改动、新生成的文件、几份初稿；右栏太窄，初稿要并排比就开宽弹窗。 */
export function Delivery({
  task,
  nameOf,
}: {
  readonly task: CenterTaskItem;
  readonly nameOf: (memberId: string) => string;
}) {
  const host = useHost();
  const [copied, setCopied] = useState('');
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const [comparing, setComparing] = useState(false);
  const hasSubmission =
    task.changedFiles.length > 0 || task.artifacts.length > 0 || task.drafts.length > 0;
  if (!hasSubmission) return null;

  const locationOf = (file: string): string => {
    const artifactPath = task.artifacts.find((item) => item.path === file)?.absolutePath ?? '';
    if (artifactPath !== '') return artifactPath;
    const root = task.workspacePath !== '' ? task.workspacePath : task.repoPath;
    return root === '' ? file : `${root}/${file}`;
  };
  async function copy(file: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(locationOf(file));
      setCopied(file);
    } catch {
      setCopied('');
    }
  }
  async function act(file: string, action: DeliveryFileAction): Promise<void> {
    setErrors((current) => ({ ...current, [file]: '' }));
    try {
      const result = await deliveryFile(host, task.id, file, action);
      setErrors((current) => ({
        ...current,
        [file]: result.ok ? '' : `${FAILED[action]}：${result.reason ?? '原因不明'}`,
      }));
    } catch {
      setErrors((current) => ({ ...current, [file]: `${FAILED[action]}：文件可能已被移动或删除` }));
    }
  }
  const fileActions = (file: string) => (
    <>
      <button type="button" className="link-btn" onClick={() => void copy(file)}>
        {copied === file ? '已复制位置' : '复制位置'}
      </button>
      <button type="button" className="link-btn" onClick={() => void act(file, 'open')}>
        打开
      </button>
      <button type="button" className="link-btn" onClick={() => void act(file, 'reveal')}>
        在文件夹里显示
      </button>
      {(errors[file] ?? '') !== '' && (
        <span className="tc-files" role="status">
          {errors[file]}
        </span>
      )}
    </>
  );

  return (
    <section className="tc-delivery" aria-label="交回的内容">
      {task.drafts.length > 0 && (
        <>
          <div className="tc-drafts-head">
            <h5>整合前各成员的初稿</h5>
            <button type="button" className="link-btn" onClick={() => setComparing(true)}>
              并排看
            </button>
          </div>
          <div className="tc-drafts">
            {task.drafts.map((draft) => (
              <section
                key={draft.memberId}
                className="tc-draft"
                aria-label={`${padLatin(nameOf(draft.memberId), 'after')}的初稿`}
              >
                <h6>
                  {nameOf(draft.memberId)}
                  {draft.ok ? '' : ' · 没能写出初稿'}
                </h6>
                <p>{draft.text}</p>
              </section>
            ))}
          </div>
          <Dialog.Root open={comparing} onOpenChange={setComparing}>
            <Dialog.Portal>
              <Dialog.Overlay className="dialog-overlay" />
              <Dialog.Content
                className="dialog dialog-wide tc-compare"
                aria-describedby={undefined}
              >
                <Dialog.Title className="dialog-title">{task.title} · 并排看初稿</Dialog.Title>
                <div className="tc-compare-columns">
                  {task.submissionSummary !== '' && (
                    <section className="tc-compare-column" aria-label="整合后">
                      <h6>整合后</h6>
                      <p>{task.submissionSummary}</p>
                    </section>
                  )}
                  {task.drafts.map((draft) => (
                    <section
                      key={draft.memberId}
                      className="tc-compare-column"
                      aria-label={`${padLatin(nameOf(draft.memberId), 'after')}的初稿`}
                    >
                      <h6>
                        {nameOf(draft.memberId)}
                        {draft.ok ? '' : ' · 没能写出初稿'}
                      </h6>
                      <p>{draft.text}</p>
                    </section>
                  ))}
                </div>
                <div className="dialog-actions">
                  <button type="button" className="btn" onClick={() => setComparing(false)}>
                    关闭
                  </button>
                </div>
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>
        </>
      )}
      {task.changedFiles.length > 0 && (
        <>
          <h5>改了哪些文件</h5>
          <ul className="tc-delivery-files">
            {task.changedFiles.map((file) => {
              const diff = task.diffs[file];
              return (
                <li key={file}>
                  <code>{file}</code>
                  <span className="tc-files">位置：{locationOf(file)}</span>
                  {fileActions(file)}
                  {diff !== undefined && (
                    <details className="tc-diff">
                      <summary>查看修改内容</summary>
                      <pre>{diff}</pre>
                    </details>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {task.artifacts.length > 0 && (
        <>
          <h5>新生成的文件</h5>
          <ul className="tc-delivery-files">
            {task.artifacts.map((item) => (
              <li key={item.path}>
                <code>{item.path}</code>
                <span className="tc-files">
                  {item.description === '' ? item.type : `${item.description} · ${item.type}`}
                </span>
                <span className="tc-files">位置：{item.absolutePath}</span>
                {fileActions(item.path)}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

/** 单件任务资料包：任务卡、对话、交付清单、相关记忆和产物副本放进选的文件夹，导完打开它。 */
export function HandoffExport({ taskId }: { readonly taskId: string }) {
  const host = useHost();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  async function run(): Promise<void> {
    setBusy(true);
    setNote('');
    try {
      const result = await exportHandoff(host, taskId);
      if (result.ok) {
        const missing =
          result.missing.length > 0
            ? `；${String(result.missing.length)} 个没能复制，原因写在包里的「交付清单.md」`
            : '';
        setNote(`已导出到 ${result.folder}，复制了 ${String(result.copied)} 个文件${missing}`);
      } else if (result.canceled !== true) {
        setNote(`没导出：${result.reason}`);
      }
    } catch (error: unknown) {
      setNote(`没导出：${messageOf(error)}`);
    } finally {
      setBusy(false);
    }
  }
  return (
    <p className="tc-handoff">
      <button type="button" className="link-btn" disabled={busy} onClick={() => void run()}>
        {busy ? '正在导出…' : '打包导出这项任务的资料'}
      </button>
      {note !== '' && (
        <span className="tc-files" role="status">
          {note}
        </span>
      )}
    </p>
  );
}
