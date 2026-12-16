/**
 * 打「/」弹出的菜单，和 @ 菜单同一套浮层（PickerPanel）：分模板、模式、技能、命令四类，←→ 换类。
 * 模板：「/」后面的字按名字开头、名字包含、正文包含排，常用的在前；挑中的正文换掉框里的「/…」，还能接着改。
 * 模式：普通、计划、目标，挑中就去掉「/…」切到那个模式（目标空着，拿发的第一句当目标）。
 * 技能：「我的」里「技能」文件夹下的技能（记忆插件 listSkills），挑中写上用哪个技能、把它的说明挂成附件。
 * 命令：这个对话里能做的几件事，挑中就去掉「/…」直接做。
 * 「/」在框的开头或空白后面才弹，后面再打空格、换行或「/」就当是在说话（路径不弹）。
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
import {
  CHAT_MODE_DESCRIPTIONS,
  CHAT_MODE_LABELS,
  CHAT_MODES,
  type ChatMode,
} from './composer-scope';
import { MODE_ICON } from './mode-icons';
import { PickerPanel, rowDomId, usePickerState, type PanelRow, type PanelTab } from './PickerPanel';
import { fetchSkills, filterSkills, skillInsert, type SkillItem } from './skills';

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
    label: '开侧边会话',
    hint: '旁边问一句，不打断这里',
    keywords: ['aside', 'side', '旁问', '顺便问', '分出新对话'],
  },
  {
    id: 'chat.exportSession',
    label: '导出对话',
    hint: '存成 Markdown 文件',
    keywords: ['export', '导出', '存'],
  },
  {
    id: 'groups.openSettings',
    label: '会话成员',
    hint: '看成员、换头像',
    keywords: ['settings', '设置', '成员', '头像', '小组设置'],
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

/** 模式一类按名字、说明和英文名筛，和命令同一个筛法。 */
const MODE_KEYWORDS: Readonly<Record<ChatMode, readonly string[]>> = {
  normal: ['normal', '模式'],
  plan: ['plan', '模式', '计划'],
  goal: ['goal', '模式', '目标'],
};

export function filterModes(keyword: string): readonly ChatMode[] {
  const wanted = squash(keyword);
  if (wanted === '') return CHAT_MODES;
  return CHAT_MODES.filter((mode) =>
    [CHAT_MODE_LABELS[mode], CHAT_MODE_DESCRIPTIONS[mode], ...MODE_KEYWORDS[mode]].some((word) =>
      squash(word).includes(wanted),
    ),
  );
}

/** 技能清单读到哪了：读着时不说「没有」。 */
export type SkillsRead =
  | { readonly phase: 'loading' }
  | { readonly phase: 'ready'; readonly skills: readonly SkillItem[] }
  | { readonly phase: 'error'; readonly message: string };

/** 技能一类一行都没有时那句话：读着、没读到、真没有、筛没了各一句。 */
export function skillsEmptyText(read: SkillsRead, keyword: string): string {
  if (read.phase === 'loading') return '正在读技能…';
  if (read.phase === 'error') return `没读到技能：${read.message}`;
  if (read.skills.length === 0) return '「我的」里的「技能」文件夹还没有技能';
  return `没有带「${keyword}」的技能`;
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
  mode,
  onMode,
  onSkill,
}: {
  readonly value: string;
  readonly caret: number;
  /** 框能打字、光标也在框里时才弹。 */
  readonly enabled: boolean;
  /** 换上新的整段字，光标落在 caretAt。 */
  readonly put: (next: string, caretAt: number) => void;
  /** 这个对话现在的模式：模式一类里打勾。 */
  readonly mode: ChatMode;
  /** 挑了一个模式。 */
  readonly onMode: (mode: ChatMode) => void;
  /** 挑了一个技能：把它的说明挂成附件。 */
  readonly onSkill: (file: { readonly name: string; readonly path: string }) => void;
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
  const open = typing && dismissed !== value;
  // 框里的字一变就忘掉这次 Esc：删光后再按 / 按钮、又打出同样的「/」，菜单照样弹。
  useEffect(() => {
    if (dismissed !== null && dismissed !== value) setDismissed(null);
  }, [dismissed, value]);

  useEffect(() => {
    if (typing) templates?.search(keyword);
  }, [typing, keyword, templates]);

  // 每次弹出都重读一次技能：在记忆页刚加的技能不用重开窗口。
  const [skills, setSkills] = useState<SkillsRead>({ phase: 'loading' });
  useEffect(() => {
    if (!open) return undefined;
    let alive = true;
    setSkills({ phase: 'loading' });
    fetchSkills()
      .then((list) => {
        if (alive) setSkills({ phase: 'ready', skills: list });
      })
      .catch((error: unknown) => {
        if (alive) {
          setSkills({
            phase: 'error',
            message: error instanceof Error ? error.message : String(error),
          });
        }
      });
    return () => {
      alive = false;
    };
  }, [open]);
  const shownSkills =
    skills.phase === 'ready' ? filterSkills(skills.skills, keyword).slice(0, SHOWN) : [];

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
    id: 'mode',
    label: '模式',
    listLabel: '模式',
    rows: filterModes(keyword).map((item) => ({
      key: item,
      icon: <Icon name={MODE_ICON[item]} small />,
      name: (
        <>
          {CHAT_MODE_LABELS[item]}
          {item === mode && (
            <span className="slash-current">
              <Icon name="check" small />
              <span className="visually-hidden">现在用的</span>
            </span>
          )}
        </>
      ),
      hint: CHAT_MODE_DESCRIPTIONS[item],
    })),
    empty: `没有带「${keyword}」的模式`,
  });
  tabs.push({
    id: 'skill',
    label: '技能',
    listLabel: '技能',
    rows: shownSkills.map((skill) => ({
      key: skill.path,
      icon: <Icon name="puzzle" small />,
      name: skill.name,
      hint: skill.description,
    })),
    empty: skillsEmptyText(skills, keyword),
  });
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
    if (tab.id === 'skill') {
      const skill = shownSkills.find((item) => item.path === row.key);
      if (skill === undefined) return;
      const insert = skillInsert(skill);
      put(before + insert.text + after, before.length + insert.text.length);
      onSkill(insert.file);
      return;
    }
    put(before + after, before.length);
    if (tab.id === 'mode') {
      onMode(row.key as ChatMode);
      return;
    }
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
