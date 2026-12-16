/**
 * 打「/」弹出的菜单，和 @ 菜单同一套浮层（PickerPanel）：分模板、命令两类，←→ 换类。
 * 模板：「/」后面的字按名字开头、名字包含、正文包含排，常用的在前；挑中的正文换掉框里的「/…」，还能接着改。
 * 命令：这个对话里能做的几件事，挑中就去掉「/…」直接做。
 * 「/」在框的开头或空白后面才弹，后面再打空格、换行或「/」就当是在说话（路径不弹）。
 * 模式、技能还没有给界面用的接口，等接上再加一类。
 */
import { useEffect, useState, type KeyboardEvent, type ReactNode } from 'react';
import {
  createStore,
  EMPTY_TEMPLATES,
  Icon,
  TEMPLATES,
  useHost,
  useService,
  useStore,
  type TemplatesData,
} from '@host';
import { PickerPanel, rowDomId, usePickerState, type PanelRow, type PanelTab } from './PickerPanel';

const EMPTY_STORE = createStore<TemplatesData>(() => EMPTY_TEMPLATES);
/** 一次最多列这么多条：再多就接着打字缩小范围。 */
const SHOWN = 8;
/** 光标前是「/」加一串不带空格和斜杠的字、「/」在开头或空白后面才弹。 */
const SLASH = /(?:^|\s)\/([^\s/]*)$/u;

/** 斜杠菜单里的命令：都是已经注册好的命令，编号见各插件 index。 */
export interface SlashCommand {
  readonly id: string;
  readonly label: string;
  readonly hint: string;
  readonly keywords: readonly string[];
}

export const SLASH_COMMANDS: readonly SlashCommand[] = [
  {
    id: 'groups.newSession',
    label: '新对话',
    hint: '另开一个，这里的留着',
    keywords: ['new', '新建'],
  },
  {
    id: 'chat.askAside',
    label: '分出新对话',
    hint: '旁边问一句，不打断这里',
    keywords: ['aside', '旁问', '顺便问'],
  },
  {
    id: 'chat.exportSession',
    label: '导出对话',
    hint: '存成 Markdown 文件',
    keywords: ['export', '导出', '存'],
  },
  {
    id: 'groups.openSettings',
    label: '小组设置',
    hint: '改名、成员、头像',
    keywords: ['settings', '设置', '成员', '头像'],
  },
];

function squash(value: string): string {
  return value.replace(/\s+/gu, '').toLowerCase();
}

/** 命令按名字和搜词筛：去掉空格、不分大小写，包含就留下；没打字全留。 */
export function filterSlashCommands(
  commands: readonly SlashCommand[],
  keyword: string,
): readonly SlashCommand[] {
  const wanted = squash(keyword);
  if (wanted === '') return commands;
  return commands.filter((command) =>
    [command.label, command.id, ...command.keywords].some((word) => squash(word).includes(wanted)),
  );
}

function firstLine(body: string): string {
  return (body.split(/\r?\n/u).find((line) => line.trim() !== '') ?? '').trim();
}

export interface SlashPicker {
  readonly open: boolean;
  /** 挑中的那一条在列表里的编号，交给输入框的 aria-activedescendant。 */
  readonly activeId: string | undefined;
  /** 输入框的按键先给它：上下键挑、左右换类、回车或 Tab 放进框里、Esc 关掉；它处理了返回 true。 */
  readonly onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly content: ReactNode;
}

export function useSlashPicker({
  value,
  caret,
  enabled,
  put,
}: {
  readonly value: string;
  readonly caret: number;
  /** 框能打字、光标也在框里时才弹。 */
  readonly enabled: boolean;
  /** 换上新的整段字，光标落在 caretAt。 */
  readonly put: (next: string, caretAt: number) => void;
}): SlashPicker {
  const templates = useService(TEMPLATES);
  const host = useHost();
  const found = useStore(templates?.store ?? EMPTY_STORE, (state) => state.found);
  const hasAny = useStore(templates?.store ?? EMPTY_STORE, (state) => state.all.length > 0);
  const match = enabled ? SLASH.exec(value.slice(0, caret)) : null;
  const typing = match !== null;
  const keyword = match?.[1] ?? '';
  // Esc 关掉时记下那一刻框里的字：接着打字又会打开，不用再按别的键。
  const [dismissed, setDismissed] = useState<string | null>(null);
  // 框里的字一变就忘掉上次关的那一刻：清空后再打同样的字、或点按钮放进同样的字，照样弹出来。
  if (dismissed !== null && dismissed !== value) setDismissed(null);
  const open = typing && dismissed !== value;

  useEffect(() => {
    if (typing) templates?.search(keyword);
  }, [typing, keyword, templates]);

  const shownTemplates = found.keyword === keyword ? found.templates.slice(0, SHOWN) : [];
  const commands = filterSlashCommands(SLASH_COMMANDS, keyword);
  const tabs: PanelTab[] = [];
  if (templates !== undefined) {
    tabs.push({
      id: 'template',
      label: '模板',
      listLabel: '提示词模板',
      listClass: 'slash-list',
      rows: shownTemplates.map((template) => ({
        key: template.id,
        icon: <Icon name="template" small />,
        name: template.name,
        hint: firstLine(template.body),
        className: 'slash-item',
      })),
      empty: hasAny ? `没找到带「${keyword}」的模板，换个词试试` : '还没有提示词模板',
      extra: (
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
      ),
    });
  }
  tabs.push({
    id: 'command',
    label: '命令',
    listLabel: '命令',
    rows: commands.map((command) => ({
      key: command.id,
      icon: <Icon name="slash" small />,
      name: command.label,
      hint: command.hint,
    })),
    empty: `没有带「${keyword}」的命令`,
  });

  function pick(tab: PanelTab, row: PanelRow): void {
    setDismissed(null);
    const start = caret - keyword.length - 1;
    const before = value.slice(0, start);
    const after = value.slice(caret);
    if (tab.id === 'template') {
      const template = shownTemplates.find((item) => item.id === row.key);
      if (template === undefined) return;
      put(before + template.body + after, before.length + template.body.length);
      templates?.use(template.id);
      return;
    }
    put(before + after, before.length);
    host.commands.run(row.key);
  }

  const state = usePickerState({
    open,
    resetKey: keyword,
    tabs,
    pick,
    close: () => setDismissed(value),
  });
  const current = tabs[state.tab];

  return {
    open,
    activeId:
      open && current !== undefined && state.active >= 0
        ? rowDomId('slash', current, state.active)
        : undefined,
    onKeyDown: state.onKeyDown,
    onOpenChange: (next) => {
      if (!next) setDismissed(value);
    },
    content: open ? (
      <PickerPanel
        idPrefix="slash"
        className="slash-picker"
        label="斜杠菜单"
        tabs={tabs}
        state={state}
        onPick={pick}
      />
    ) : null,
  };
}
