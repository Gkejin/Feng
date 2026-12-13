import { useEffect, useState, type KeyboardEvent, type ReactNode } from 'react';
import {
  createStore,
  EMPTY_TEMPLATES,
  Popover,
  TEMPLATES,
  useHost,
  useService,
  useStore,
  type PromptTemplate,
  type TemplatesData,
} from '@host';

const EMPTY_STORE = createStore<TemplatesData>(() => EMPTY_TEMPLATES);
/** 一次最多列这么多条：再多就接着打字缩小范围。 */
const SHOWN = 8;
/** 框里只有「/」开头的一个词时才挑模板：打了空格或换行就当是在说话。 */
const SLASH = /^\/(\S*)$/u;

function firstLine(body: string): string {
  return (body.split(/\r?\n/u).find((line) => line.trim() !== '') ?? '').trim();
}

export interface SlashPicker {
  readonly open: boolean;
  /** 挑中的那一条在列表里的编号，交给输入框的 aria-activedescendant。 */
  readonly activeId: string | undefined;
  /** 输入框的按键先给它：上下键挑、回车或 Tab 放进框里、Esc 关掉；它处理了返回 true。 */
  readonly onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly content: ReactNode;
}

/**
 * 输入框里打「/」挑提示词模板：「/」后面的字按名字开头、名字包含、正文包含排，常用的在前；
 * 挑中的模板正文换掉框里的「/…」，还能接着改。没装基础界面插件就什么都不出。
 */
export function useSlashPicker(
  value: string,
  disabled: boolean,
  put: (body: string) => void,
): SlashPicker {
  const templates = useService(TEMPLATES);
  const host = useHost();
  const found = useStore(templates?.store ?? EMPTY_STORE, (state) => state.found);
  const hasAny = useStore(templates?.store ?? EMPTY_STORE, (state) => state.all.length > 0);
  const match = templates === undefined || disabled ? null : SLASH.exec(value);
  const typing = match !== null;
  const keyword = match?.[1] ?? '';
  // Esc 关掉时记下那一刻框里的字：接着打字又会打开，不用再按别的键。
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const open = typing && dismissed !== value;
  const choices = found.keyword === keyword ? found.templates.slice(0, SHOWN) : [];
  const current = choices[Math.min(active, choices.length - 1)];

  useEffect(() => {
    if (typing) templates?.search(keyword);
  }, [typing, keyword, templates]);

  useEffect(() => {
    setActive(0);
  }, [keyword]);

  function pick(template: PromptTemplate): void {
    put(template.body);
    templates?.use(template.id);
    setDismissed(null);
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
    if (!open) return false;
    if (event.key === 'Escape') {
      event.preventDefault();
      setDismissed(value);
      return true;
    }
    if (choices.length === 0 || current === undefined) return false;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive((index) => (index + step + choices.length) % choices.length);
      return true;
    }
    if (
      (event.key === 'Enter' || event.key === 'Tab') &&
      !event.nativeEvent.isComposing &&
      !event.shiftKey &&
      !event.ctrlKey
    ) {
      event.preventDefault();
      pick(current);
      return true;
    }
    return false;
  }

  const content = open ? (
    <Popover.Portal>
      <Popover.Content
        className="popover slash-picker"
        side="top"
        align="start"
        sideOffset={8}
        collisionPadding={16}
        aria-label="提示词模板"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
      >
        {choices.length > 0 ? (
          <ul className="slash-list" role="listbox" aria-label="提示词模板">
            {choices.map((template, index) => (
              <li
                key={template.id}
                id={`slash-${template.id}`}
                role="option"
                aria-selected={template === current}
                className={template === current ? 'slash-item is-active' : 'slash-item'}
                onMouseEnter={() => setActive(index)}
                onMouseDown={(event) => {
                  // 按下就放进框里：不让输入框先丢焦点。
                  event.preventDefault();
                  pick(template);
                }}
              >
                <b className="slash-name">{template.name}</b>
                <span className="slash-preview">{firstLine(template.body)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="slash-empty">
            {hasAny ? `没找到带「${keyword}」的模板，换个词试试` : '还没有提示词模板'}
          </p>
        )}
        <div className="slash-foot">
          {/* 一条都没对上时回车会直接把框里的字发出去，不能再写「回车放进框里」 */}
          <span>{choices.length > 0 ? '回车放进框里 · Esc 关掉' : 'Esc 关掉'}</span>
          <button
            type="button"
            className="link-btn"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              setDismissed(value);
              host.navigation.request('settings', { targetId: 'prompt-templates' });
            }}
          >
            {hasAny ? '管理模板' : '去加一条'}
          </button>
        </div>
      </Popover.Content>
    </Popover.Portal>
  ) : null;

  return {
    open,
    activeId: open && current !== undefined ? `slash-${current.id}` : undefined,
    onKeyDown,
    onOpenChange: (next) => {
      if (!next) setDismissed(value);
    },
    content,
  };
}
