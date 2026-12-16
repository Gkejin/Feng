/**
 * S29 命令面板：Ctrl+K 打开，输入即筛、上下键选、回车执行、Esc 关闭并把焦点还回原处。
 * 面板只负责更快到达——每条命令在界面上另有可见的家（菜单项或按钮）。
 */
import { Dialog, Keycaps } from '@host';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { paletteKey } from './palette-keys';
import './command-palette.css';

/**
 * 要先填一项再执行的命令：填写这一步顶上那行写命令名（就是条目的名字），下面只留一个输入框。
 * submit 办成回 ''，面板关上；办不成回一句话，显示在输入框下面，改了输入就收起。
 */
export interface PalettePrompt {
  readonly placeholder: string;
  readonly submit: (value: string) => string;
}

/** 面板里的一项：名字与菜单同名，键位真有才写。 */
export interface PaletteItem {
  readonly id: string;
  readonly label: string;
  readonly shortcut?: string;
  readonly keywords?: readonly string[];
  readonly disabled?: boolean;
  readonly run: () => void;
  readonly prompt?: PalettePrompt;
}

/** 没有匹配时举的例子：只写界面上一定有入口的几条。 */
const HINTS = ['新对话', '设置', '任务中心', '通知'];

/**
 * 底下一行写怎么用：普通人不知道能用方向键和 Esc（挑刺第二轮第 12 条）。
 * 看得见的那行用箭头符号，读屏念不顺，另给一句整话；搜索框用 aria-describedby 指过来，一进面板就念。
 */
export function PaletteKeys({ id }: { readonly id: string }) {
  return (
    <p className="command-palette-keys" id={id}>
      <span aria-hidden="true">↑↓ 选 · 回车打开 · Esc 关闭</span>
      <span className="sr-only">上下方向键选，回车打开，Esc 关闭</span>
    </p>
  );
}

/** 输入即筛：名字开头 > 名字里有 > 别名里有；同一档里保持登记顺序。 */
export function matchCommands(
  items: readonly PaletteItem[],
  query: string,
): readonly PaletteItem[] {
  const term = query.trim().toLowerCase();
  if (term === '') {
    return items;
  }
  const scored: { readonly item: PaletteItem; readonly rank: number }[] = [];
  for (const item of items) {
    const label = item.label.toLowerCase();
    const rank = label.startsWith(term)
      ? 0
      : label.includes(term)
        ? 1
        : [label, ...(item.keywords ?? []).map((word) => word.toLowerCase())].some((word) =>
              word.includes(term),
            )
          ? 2
          : -1;
    if (rank >= 0) {
      scored.push({ item, rank });
    }
  }
  scored.sort((left, right) => left.rank - right.rank);
  return scored.map((entry) => entry.item);
}

export function CommandPalette({
  open,
  items,
  onClose,
}: {
  readonly open: boolean;
  readonly items: readonly PaletteItem[];
  /** true：关掉并把焦点还回打开前的地方；false：命令自己接管焦点。 */
  readonly onClose: (restoreFocus: boolean) => void;
}) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [asking, setAsking] = useState<{
    readonly title: string;
    readonly prompt: PalettePrompt;
  } | null>(null);
  const [promptValue, setPromptValue] = useState('');
  const [promptError, setPromptError] = useState('');
  const promptRef = useRef<HTMLInputElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const wasAsking = useRef(false);
  const listId = useId();
  const keysId = `${listId}-keys`;
  const optionId = (index: number): string => `${listId}-${index}`;

  const matches = useMemo(() => matchCommands(items, query), [items, query]);
  const firstEnabled = matches.findIndex((item) => item.disabled !== true);
  const current =
    matches.length === 0
      ? -1
      : matches[active]?.disabled === true
        ? firstEnabled
        : Math.min(active, matches.length - 1);

  // 每次打开都从头来：上一轮搜的词和光标位置不留在框里。
  useEffect(() => {
    if (open) {
      setQuery('');
      setActive(0);
      setAsking(null);
      setPromptValue('');
      setPromptError('');
    }
  }, [open]);

  // 进填写这一步焦点进输入框；按 Esc 退回命令列表，焦点回搜索框。
  useEffect(() => {
    if (asking !== null) {
      promptRef.current?.focus();
    } else if (wasAsking.current) {
      searchRef.current?.focus();
    }
    wasAsking.current = asking !== null;
  }, [asking]);

  useEffect(() => {
    setActive(0);
  }, [query]);

  function runAt(index: number): void {
    const item = matches[index];
    if (item === undefined || item.disabled === true) {
      return;
    }
    if (item.prompt !== undefined) {
      setAsking({ title: item.label, prompt: item.prompt });
      setPromptValue('');
      setPromptError('');
      setQuery('');
      setActive(0);
      return;
    }
    onClose(false);
    item.run();
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (asking !== null) {
      return;
    }
    // 输入法拼字时回车是上屏、上下键是选字，不当成面板的执行和换选中项。
    const action = paletteKey(event.key, event.nativeEvent.isComposing);
    if (action === 'down' || action === 'up') {
      event.preventDefault();
      if (matches.length === 0) {
        return;
      }
      const step = action === 'down' ? 1 : -1;
      setActive((index) => {
        for (let offset = 1; offset <= matches.length; offset += 1) {
          const next = (index + step * offset + matches.length * 2) % matches.length;
          if (matches[next]?.disabled !== true) return next;
        }
        return index;
      });
      return;
    }
    if (action === 'run') {
      event.preventDefault();
      runAt(current);
      return;
    }
    if (action === 'stay') {
      // 框里只有输入框一个停点：Tab 在这里不出框，背后的界面已经 inert。
      event.preventDefault();
    }
  }

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          onClose(true);
        }
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay command-palette-overlay" />
        <Dialog.Content
          className="command-palette"
          role="dialog"
          aria-modal="true"
          aria-describedby={undefined}
          data-testid="command-palette"
          onKeyDown={onKeyDown}
          // 关上后焦点归谁由 App 定（Esc 还回原处，执行了命令就交给那条命令），共用的「还回打开前」不插手
          onCloseAutoFocus={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => {
            // 填写这一步 Esc 只退回命令列表。Radix 在 document 捕获阶段就收面板，比 onKeyDown 早，只能拦在这里
            if (asking === null) return;
            event.preventDefault();
            setAsking(null);
            setPromptError('');
          }}
        >
          <Dialog.Title className="sr-only">命令面板</Dialog.Title>
          {asking !== null ? (
            // 填写这一步：顶上那行换成正在执行的命令名，看得出在填什么。
            <p className="command-palette-prompt-title" id={`${listId}-title`}>
              {asking.title}
            </p>
          ) : (
            <input
              ref={searchRef}
              className="command-palette-input"
              type="text"
              role="combobox"
              aria-label="搜你想做的事"
              aria-expanded="true"
              aria-controls={listId}
              aria-activedescendant={current >= 0 ? optionId(current) : undefined}
              aria-autocomplete="list"
              aria-describedby={keysId}
              placeholder="搜你想做的事，回车打开"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          )}
          {asking !== null ? (
            <form
              className="command-palette-prompt"
              onSubmit={(event) => {
                event.preventDefault();
                const problem = asking.prompt.submit(promptValue);
                if (problem !== '') {
                  setPromptError(problem);
                  return;
                }
                onClose(false);
              }}
            >
              <input
                ref={promptRef}
                className="command-palette-prompt-input"
                type="text"
                inputMode="url"
                aria-labelledby={`${listId}-title`}
                aria-invalid={promptError !== ''}
                aria-describedby={promptError !== '' ? `${listId}-error` : undefined}
                placeholder={asking.prompt.placeholder}
                value={promptValue}
                onChange={(event) => {
                  setPromptValue(event.target.value);
                  setPromptError('');
                }}
              />
              {promptError !== '' ? (
                <p id={`${listId}-error`} className="command-palette-prompt-error" role="alert">
                  {promptError}
                </p>
              ) : null}
            </form>
          ) : matches.length === 0 ? (
            <p className="command-palette-empty" role="status">
              没找到和「{query.trim()}」有关的操作。换一个词试试：{HINTS.join('、')}。
            </p>
          ) : (
            <ul className="command-palette-list" id={listId} role="listbox" aria-label="可以做的事">
              {matches.map((item, index) => (
                <li
                  key={item.id}
                  id={optionId(index)}
                  role="option"
                  aria-selected={index === current}
                  aria-disabled={item.disabled === true}
                  className={
                    'command-palette-item' +
                    (index === current ? ' is-active' : '') +
                    (item.disabled === true ? ' is-disabled' : '')
                  }
                  onMouseMove={() => setActive(index)}
                  onClick={() => runAt(index)}
                >
                  <span className="command-palette-label">{item.label}</span>
                  {(item.shortcut ?? '') !== '' && (
                    <Keycaps shortcut={item.shortcut ?? ''} className="command-palette-shortcut" />
                  )}
                </li>
              ))}
            </ul>
          )}
          <PaletteKeys id={keysId} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
