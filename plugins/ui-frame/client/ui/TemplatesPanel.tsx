import { useState } from 'react';
import {
  Icon,
  messageOf,
  TEMPLATES,
  useRequiredService,
  useStore,
  type PromptTemplate,
} from '@host';
import { cancelsEditor } from './editor-keys';

/** 正在改的那条；编号是空串表示新加的。 */
interface Editing {
  readonly id: string;
  readonly name: string;
  readonly body: string;
}

const NAME_MAX = 40;

function firstLine(body: string): string {
  const line = body.split(/\r?\n/u).find((item) => item.trim() !== '') ?? '';
  return line.trim();
}

function Editor({
  value,
  busy,
  onChange,
  onSave,
  onCancel,
}: {
  value: Editing;
  busy: boolean;
  onChange: (next: Editing) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  return (
    <form
      className="templates-editor"
      onSubmit={(event) => {
        event.preventDefault();
        onSave();
      }}
    >
      <label className="templates-field">
        <span>名字</span>
        <input
          className="field-input"
          autoFocus
          maxLength={NAME_MAX}
          value={value.name}
          placeholder="比如：周报、代码复查"
          onChange={(event) => onChange({ ...value, name: event.target.value })}
        />
      </label>
      <label className="templates-field">
        <span>正文</span>
        <textarea
          className="field-input"
          rows={4}
          value={value.body}
          placeholder="挑这条时放进输入框的话"
          onChange={(event) => onChange({ ...value, body: event.target.value })}
          onKeyDown={(event) => {
            // 输入法拼字时的 Esc 是取消拼字，不收起编辑框。
            if (cancelsEditor(event.key, event.nativeEvent.isComposing)) {
              event.preventDefault();
              onCancel();
            }
          }}
        />
      </label>
      <div className="templates-editor-actions">
        <button
          type="submit"
          className="btn btn-primary"
          aria-disabled={value.name.trim() === '' || busy}
        >
          存好
        </button>
        <button type="button" className="link-btn" onClick={onCancel}>
          {value.id === '' ? '不加了' : '不改了'}
        </button>
      </div>
    </form>
  );
}

/** 设置页「提示词模板」一节：加、改名改正文、删；在输入框里打「/」就能挑。 */
export function TemplatesPanel() {
  const service = useRequiredService(TEMPLATES);
  const data = useStore(service.store);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [confirming, setConfirming] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  /** doing 是这一步要做的事：报错写成「没能<doing>：原因」，这一栏没有重试按钮，所以说一句再点一次。 */
  async function run(doing: string, action: () => Promise<void>, done: () => void): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await action();
      done();
    } catch (failure: unknown) {
      setError(`没能${doing}：${messageOf(failure)}。再点一次试试`);
    } finally {
      setBusy(false);
    }
  }

  function save(): void {
    const target = editing;
    if (target === null || target.name.trim() === '') return;
    const name = target.name.trim();
    if (target.id === '') {
      void run(
        '新建这个提示词模板',
        () => service.create(name, target.body),
        () => setEditing(null),
      );
      return;
    }
    const before = data.all.find((item) => item.id === target.id);
    void run(
      '改这个提示词模板',
      async () => {
        if (before?.name !== name) await service.rename(target.id, name);
        if (before?.body !== target.body) await service.update(target.id, target.body);
      },
      () => setEditing(null),
    );
  }

  function row(template: PromptTemplate) {
    if (editing?.id === template.id) {
      return (
        <li key={template.id} className="templates-row is-editing">
          <Editor
            value={editing}
            busy={busy}
            onChange={setEditing}
            onSave={save}
            onCancel={() => setEditing(null)}
          />
        </li>
      );
    }
    const preview = firstLine(template.body);
    return (
      <li key={template.id} className="templates-row">
        <div className="templates-main">
          <b className="templates-name">{template.name}</b>
          <span className="templates-preview" title={template.body}>
            {preview === '' ? '（正文是空的）' : preview}
          </span>
        </div>
        <span className="templates-count">
          {template.useCount > 0 ? `用过 ${template.useCount} 次` : '还没用过'}
        </span>
        {confirming === template.id ? (
          <span
            className="templates-confirm"
            role="group"
            aria-label={`删掉「${template.name}」？删了找不回`}
          >
            删掉「{template.name}」？删了找不回
            <button
              type="button"
              className="btn btn-danger"
              onClick={() =>
                void run(
                  '删掉这个提示词模板',
                  () => service.remove(template.id),
                  () => setConfirming(''),
                )
              }
            >
              删掉
            </button>
            <button type="button" className="link-btn" autoFocus onClick={() => setConfirming('')}>
              留着
            </button>
          </span>
        ) : (
          <span className="templates-actions">
            <button
              type="button"
              className="icon-btn"
              aria-label={`改「${template.name}」`}
              title="改这条"
              onClick={() => {
                setConfirming('');
                setEditing({ id: template.id, name: template.name, body: template.body });
              }}
            >
              <Icon name="pencil" small />
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-label={`删掉「${template.name}」`}
              title="删掉这条"
              onClick={() => {
                setEditing(null);
                setConfirming(template.id);
              }}
            >
              <Icon name="trash" small />
            </button>
          </span>
        )}
      </li>
    );
  }

  return (
    <section className="settings-group templates-panel" data-group="提示词模板">
      <h2 className="settings-group-title" title="在输入框里打「/」挑一条，正文放进框里还能再改。">
        提示词模板
      </h2>
      <div className="templates-head" data-settings-key="prompt-templates">
        {/* 用法说明不挂灰色小字（走查第 81 条）：读屏照念，眼睛看标题的悬停提示。 */}
        <p className="sr-only">在输入框里打「/」挑一条，正文放进框里还能再改。</p>
        <button
          type="button"
          className="btn"
          disabled={editing?.id === ''}
          onClick={() => {
            setConfirming('');
            setEditing({ id: '', name: '', body: '' });
          }}
        >
          <Icon name="plus" small />
          加一条
        </button>
      </div>
      {data.notice !== '' && <p className="templates-notice">{data.notice}</p>}
      {editing?.id === '' && (
        <Editor
          value={editing}
          busy={busy}
          onChange={setEditing}
          onSave={save}
          onCancel={() => setEditing(null)}
        />
      )}
      {!data.ready ? (
        <p className="templates-empty">正在读取…</p>
      ) : data.all.length === 0 ? (
        editing === null && (
          <p className="templates-empty">还没有提示词模板，点上面的「加一条」把常用的话存下来</p>
        )
      ) : (
        <ul className="templates-list" aria-label="提示词模板">
          {data.all.map(row)}
        </ul>
      )}
      {error !== '' && (
        <p className="templates-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
