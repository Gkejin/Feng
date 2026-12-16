/**
 * 项目页的几张弹窗：登记、编辑、移出确认、公开体检结果。
 * 焦点圈在弹窗里（宿主的 Dialog 自带），Esc 和右上角 × 都能关；正在办的时候不让关。
 */
import { Dialog, DialogCloseX } from '@host';
import { useState, type ReactNode } from 'react';
import {
  folderFacts,
  gateHeadline,
  gateModeText,
  issueLocation,
  visibilityLabel,
  type FolderInfo,
  type GateResult,
  type ProjectView,
  type Visibility,
} from './model';

interface ShellProps {
  readonly title: string;
  readonly busy: boolean;
  readonly wide?: boolean;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

export function DialogShell({ title, busy, wide = false, onClose, children }: ShellProps) {
  return (
    <Dialog.Root open onOpenChange={(next) => (next || busy ? undefined : onClose())}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content
          className={wide ? 'dialog dialog-wide pj-dialog' : 'dialog pj-dialog'}
          aria-describedby={undefined}
        >
          <Dialog.Title className="dialog-title">{title}</Dialog.Title>
          <DialogCloseX />
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function VisibilityChoice({
  name,
  value,
  onChange,
}: {
  readonly name: string;
  readonly value: Visibility | null;
  readonly onChange: (value: Visibility) => void;
}) {
  return (
    <fieldset className="field">
      <legend className="field-label">分类</legend>
      <div className="pj-choices">
        <label className="check">
          <input
            type="radio"
            name={name}
            checked={value === 'open-source'}
            onChange={() => onChange('open-source')}
          />
          开源：派活自动加公开红线，并回前自动挡隐私
        </label>
        <label className="check">
          <input
            type="radio"
            name={name}
            checked={value === 'private'}
            onChange={() => onChange('private')}
          />
          私人：按项目自己的规矩办，并回前只查密钥
        </label>
      </div>
    </fieldset>
  );
}

export interface RegisterInput {
  readonly path: string;
  readonly name: string;
  readonly visibility: Visibility;
  readonly note: string;
  readonly memoryProject: string;
}

/** 登记弹窗：文件夹已经选好，名字按文件夹名填好，只差点选开源或私人。 */
export function RegisterDialog({
  folder,
  busy,
  error,
  onSubmit,
  onClose,
}: {
  readonly folder: FolderInfo;
  readonly busy: boolean;
  readonly error: string;
  readonly onSubmit: (input: RegisterInput) => void;
  readonly onClose: () => void;
}) {
  const [name, setName] = useState(folder.suggestedName);
  const [visibility, setVisibility] = useState<Visibility | null>(null);
  const [note, setNote] = useState('');
  const [memoryProject, setMemoryProject] = useState(folder.memoryProject ?? '');
  const ready = name.trim() !== '' && visibility !== null && !busy;
  return (
    <DialogShell title="登记项目" busy={busy} onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!ready || visibility === null) return;
          onSubmit({ path: folder.path, name, visibility, note, memoryProject });
        }}
      >
        <div className="field">
          <span className="field-label">文件夹</span>
          <p className="pj-path" title={folder.path}>
            {folder.path}
          </p>
          <span className="field-hint">
            {folderFacts(folder).join('，')}。登记不会搬动或改写这个文件夹。
          </span>
        </div>
        <label className="field">
          <span className="field-label">项目名</span>
          <input
            className="field-input"
            value={name}
            maxLength={80}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <VisibilityChoice
          name="pj-register-visibility"
          value={visibility}
          onChange={setVisibility}
        />
        <label className="field">
          <span className="field-label">一句话说明（可不填）</span>
          <input
            className="field-input"
            value={note}
            maxLength={200}
            onChange={(event) => setNote(event.target.value)}
          />
        </label>
        <label className="field">
          <span className="field-label">记忆仓库里的资料目录（可不填）</span>
          <input
            className="field-input"
            value={memoryProject}
            maxLength={80}
            placeholder="我的/项目/ 下的文件夹名"
            onChange={(event) => setMemoryProject(event.target.value)}
          />
        </label>
        {error === '' ? null : (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button type="submit" className="btn btn-primary" disabled={!ready}>
            {busy ? '正在登记…' : visibility === null ? '先选开源或私人' : '登记'}
          </button>
        </div>
      </form>
    </DialogShell>
  );
}

export interface EditInput {
  readonly name: string;
  readonly visibility: Visibility;
  readonly note: string;
  readonly memoryProject: string;
  readonly gateEnabled: boolean;
  readonly readonlyGuard: boolean;
}

/** 编辑弹窗：改名字、分类、说明、资料目录和两个开关；换文件夹走「重新定位」。 */
export function EditDialog({
  project,
  busy,
  error,
  onSubmit,
  onClose,
}: {
  readonly project: ProjectView;
  readonly busy: boolean;
  readonly error: string;
  readonly onSubmit: (input: EditInput) => void;
  readonly onClose: () => void;
}) {
  const [name, setName] = useState(project.name);
  const [visibility, setVisibility] = useState<Visibility>(project.visibility);
  const [note, setNote] = useState(project.note ?? '');
  const [memoryProject, setMemoryProject] = useState(project.memoryProject ?? '');
  const [gateEnabled, setGateEnabled] = useState(project.gateEnabled);
  const [readonlyGuard, setReadonlyGuard] = useState(project.readonlyGuard);
  const ready = name.trim() !== '' && !busy;
  const changeVisibility = (next: Visibility): void => {
    setVisibility(next);
    // 换分类时门禁开关回到新分类的默认：开源开、私人关；之后还能手动改。
    if (next !== visibility) setGateEnabled(next === 'open-source');
  };
  return (
    <DialogShell title={`编辑「${project.name}」`} busy={busy} onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!ready) return;
          onSubmit({ name, visibility, note, memoryProject, gateEnabled, readonlyGuard });
        }}
      >
        <label className="field">
          <span className="field-label">项目名</span>
          <input
            className="field-input"
            value={name}
            maxLength={80}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <VisibilityChoice
          name="pj-edit-visibility"
          value={visibility}
          onChange={changeVisibility}
        />
        <label className="field">
          <span className="field-label">一句话说明（可不填）</span>
          <input
            className="field-input"
            value={note}
            maxLength={200}
            onChange={(event) => setNote(event.target.value)}
          />
        </label>
        <label className="field">
          <span className="field-label">记忆仓库里的资料目录（可不填）</span>
          <input
            className="field-input"
            value={memoryProject}
            maxLength={80}
            placeholder="我的/项目/ 下的文件夹名"
            onChange={(event) => setMemoryProject(event.target.value)}
          />
        </label>
        <fieldset className="field">
          <legend className="field-label">开关</legend>
          <div className="pj-choices">
            <label className="check">
              <input
                type="checkbox"
                checked={gateEnabled}
                onChange={(event) => setGateEnabled(event.target.checked)}
              />
              并回前跑全套防泄露检查
            </label>
            <span className="field-hint">{gateModeText(visibility, gateEnabled)}</span>
            <label className="check">
              <input
                type="checkbox"
                checked={readonlyGuard}
                onChange={(event) => setReadonlyGuard(event.target.checked)}
              />
              只读保护：派活只看不改这个文件夹
            </label>
          </div>
        </fieldset>
        {error === '' ? null : (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button type="submit" className="btn btn-primary" disabled={!ready}>
            {busy ? '正在保存…' : '保存'}
          </button>
        </div>
      </form>
    </DialogShell>
  );
}

/** 移出确认：明说只从清单移出，不删电脑上的文件夹。 */
export function RemoveDialog({
  project,
  busy,
  error,
  onConfirm,
  onClose,
}: {
  readonly project: ProjectView;
  readonly busy: boolean;
  readonly error: string;
  readonly onConfirm: () => void;
  readonly onClose: () => void;
}) {
  return (
    <DialogShell title={`移出「${project.name}」`} busy={busy} onClose={onClose}>
      <p className="dialog-text">只从风的项目清单移出，不删除电脑上的项目文件夹。</p>
      <p className="pj-path" title={project.rootPath}>
        {project.rootPath}
      </p>
      {error === '' ? null : (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      <div className="dialog-actions">
        <button type="button" className="btn" disabled={busy} onClick={onClose}>
          取消
        </button>
        <button type="button" className="btn btn-danger" disabled={busy} onClick={onConfirm}>
          {busy ? '正在移出…' : '移出清单'}
        </button>
      </div>
    </DialogShell>
  );
}

/** 公开体检：跑的时候显示正在查，跑完逐条列出文件和行号，不显示命中的原文。 */
export function GateDialog({
  project,
  result,
  error,
  onRetry,
  onClose,
}: {
  readonly project: ProjectView;
  readonly result: GateResult | null;
  readonly error: string;
  readonly onRetry: () => void;
  readonly onClose: () => void;
}) {
  const running = result === null && error === '';
  return (
    <DialogShell title={`公开体检：${project.name}`} busy={false} wide onClose={onClose}>
      <p className="dialog-text">
        查{visibilityLabel(project.visibility)}
        项目里的密钥令牌、本机用户目录、私人词、聊天原话、用户数据和超大文件。只读不改。
      </p>
      {running ? (
        <p className="pj-state is-loading" aria-busy="true" role="status">
          正在逐个文件检查，大项目要等一会儿…
        </p>
      ) : null}
      {error === '' ? null : (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      {result === null ? null : (
        <>
          <p
            className={result.passed ? 'pj-gate-head is-pass' : 'pj-gate-head is-fail'}
            role="status"
          >
            {gateHeadline(result)}
          </p>
          {result.issues.length === 0 ? null : (
            <ul className="pj-issues">
              {result.issues.map((issue, index) => (
                <li
                  key={`${issue.file}:${issue.line ?? 0}:${issue.kind}:${index}`}
                  className="pj-issue"
                >
                  <span className="pj-issue-where">{issueLocation(issue)}</span>
                  <span className="pj-issue-what">{issue.message}</span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <div className="dialog-actions">
        {running ? null : (
          <button type="button" className="btn" onClick={onRetry}>
            再查一次
          </button>
        )}
        <button type="button" className="btn btn-primary" onClick={onClose}>
          {running ? '后台继续查，先关上' : '关闭'}
        </button>
      </div>
    </DialogShell>
  );
}
