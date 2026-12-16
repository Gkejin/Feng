import { Dialog, messageOf } from '@host';
import {
  normalizeEffort,
  parseDispatchRulesStateEvent,
  THINKING_LEVEL_LABELS,
  THINKING_LEVELS,
} from '@feng/contracts';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { draftAfterRulesChange } from './dispatch-draft';
import { REGISTRY_MEMBERS } from './member-registry';
import {
  isServiceModel,
  MEMBER_MODEL_NOTE,
  SERVICE_MODEL_WARNING,
  useModelChoices,
} from './useModelChoices';
import './dispatch-rules.css';

interface TaskTag {
  id: string;
  name: string;
  keywords: string[];
}

/** 规则里存成员编号，界面写设置页成员列表里的名字；没登记的（自己加的帮手）照编号写。 */
function memberName(id: string): string {
  return REGISTRY_MEMBERS.find((member) => member.id === id)?.name ?? id;
}

/** 规则里存标签编号，界面写「任务标签」里登记的名字；没登记的照原样。 */
function tagNames(ids: readonly string[], tags: readonly TaskTag[]): string {
  return ids
    .map((id) => {
      // 标签名还空着（刚加、没起名）时照编号写，不显示成空白
      const name = tags.find((tag) => tag.id === id)?.name ?? '';
      return name === '' ? id : name;
    })
    .join('、');
}

/** 输入框里按名字填的标签换回编号存；填的不是登记过的名字就照原样存。 */
function tagIds(text: string, tags: readonly TaskTag[]): string[] {
  return text
    .split(/[、,]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((name) => tags.find((tag) => tag.name === name)?.id ?? name);
}

/** 成员先后同理：按名字填，换回编号存。 */
function memberIds(text: string): string[] {
  return text
    .split(/[、,]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((name) => REGISTRY_MEMBERS.find((member) => member.name === name)?.id ?? name);
}
type MemberTier = 'main' | 'swarm';
interface MemberRule {
  memberId: string;
  /** main 是三家主力，swarm 是辅助蜂群；后端按成员编号补默认。 */
  tier: MemberTier;
  /** 主力能不能给自己开同厂商模型的子对话，默认不能。 */
  allowSameVendorSubSessions: boolean;
  enabled: boolean;
  strengths: string;
  tags: string[];
  defaultModel: string;
  defaultEffort: string;
  keepSession: boolean;
  maxConcurrent: number;
  modelSelectable: boolean;
}
interface AssignmentRule {
  id: string;
  tags: string[];
  prefer: string[];
  exclusive: boolean;
  enabled: boolean;
}
interface ModelRoute {
  id: string;
  memberId: string;
  tags: string[];
  model: string;
  effort: string;
  fallbacks: string[];
  enabled: boolean;
}
/** 出方案时几家主力各出一份、再由一家整合。 */
interface ProposalRule {
  id: string;
  tags: string[];
  drafters: string[];
  integrator: string;
  enabled: boolean;
}
interface Rules {
  /** 主会话的成员编号；butler 是风的管家。 */
  mainSession: string;
  /** 帮手小组里说话没 @ 谁时交给谁（成员编号），默认风。 */
  chatDefaultTarget: string;
  taskTags: TaskTag[];
  members: MemberRule[];
  assignmentRules: AssignmentRule[];
  proposalRules: ProposalRule[];
  modelRoutes: ModelRoute[];
  defaultMemberOrder: string[];
  limits: {
    cardMaxChars: number;
    stepLimit: number;
    defaultMinutes: number;
    maxMinutes: number;
    totalMaxConcurrent: number;
  };
}
interface Preflight {
  ok: boolean;
  problems: string[];
  blockers: string[];
  plan: {
    memberId: string | null;
    model: string | null;
    queued: boolean;
    reasons: string[];
  };
}

const BUTLER = 'butler';
/** 没点名时默认交给风（成员编号 feng），和派活规则插件 plan.mjs 的默认一致。 */
const FENG = 'feng';
const TIERS: readonly (readonly [MemberTier, string, string])[] = [
  ['main', '主力成员', '三家主力按职责接活，也能主持主会话'],
  ['swarm', '帮手', '只接调研、查资料、局部的杂活；活要拆小，一轮做完验过再派下一轮'],
];

const EMPTY_RULES: Rules = {
  mainSession: BUTLER,
  chatDefaultTarget: FENG,
  taskTags: [],
  members: [],
  assignmentRules: [],
  proposalRules: [],
  modelRoutes: [],
  defaultMemberOrder: [],
  limits: {
    cardMaxChars: 1200,
    stepLimit: 10,
    defaultMinutes: 20,
    maxMinutes: 30,
    totalMaxConcurrent: 8,
  },
};

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}
function list(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}
function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(record) : [];
}
function rulesFrom(value: unknown): Rules {
  const raw = record(value);
  const limits = record(raw['limits']);
  return {
    mainSession: text(raw['mainSession']) || BUTLER,
    // toBackend 整份回写：这里不读进来，存别的规则时会把已选的人抹回默认
    chatDefaultTarget: text(raw['chatDefaultTarget']) || FENG,
    taskTags: records(raw['taskTags']).map((tag) => ({
      id: text(tag['id']),
      name: text(tag['name']),
      keywords: list(tag['keywords']),
    })),
    members: records(raw['members']).map((member) => ({
      memberId: text(member['memberId']),
      tier: member['tier'] === 'main' ? 'main' : 'swarm',
      allowSameVendorSubSessions: member['allowSameVendorSubSessions'] === true,
      enabled: member['enabled'] !== false,
      strengths: text(member['strengths']),
      tags: list(member['tags']),
      defaultModel: text(member['defaultModel']),
      defaultEffort: text(member['defaultEffort']),
      keepSession: member['keepSession'] !== false,
      maxConcurrent: Number(member['maxConcurrent']) || 1,
      modelSelectable: member['modelSelectable'] !== false,
    })),
    assignmentRules: records(raw['assignmentRules']).map((rule) => ({
      id: text(rule['id']),
      tags: list(record(rule['when'])['tags']),
      prefer: list(rule['prefer']),
      exclusive: rule['exclusive'] === true,
      enabled: rule['enabled'] !== false,
    })),
    proposalRules: records(raw['proposalRules']).map((rule) => ({
      id: text(rule['id']),
      tags: list(record(rule['when'])['tags']),
      drafters: list(rule['drafters']),
      integrator: text(rule['integrator']),
      enabled: rule['enabled'] === true,
    })),
    modelRoutes: records(raw['modelRoutes']).map((route) => ({
      id: text(route['id']),
      memberId: text(record(route['when'])['memberId']),
      tags: list(record(route['when'])['tags']),
      model: text(route['model']),
      effort: text(route['effort']),
      fallbacks: list(route['fallbacks']),
      enabled: route['enabled'] !== false,
    })),
    defaultMemberOrder: list(raw['defaultMemberOrder']),
    limits: {
      cardMaxChars: Number(limits['cardMaxChars']) || 1200,
      stepLimit: Number(limits['stepLimit']) || 10,
      defaultMinutes: Number(limits['defaultMinutes']) || 20,
      maxMinutes: Number(limits['maxMinutes']) || 30,
      totalMaxConcurrent: Number(limits['totalMaxConcurrent']) || 8,
    },
  };
}

function toBackend(rules: Rules): Record<string, unknown> {
  return {
    ...rules,
    members: rules.members.map((member) => ({
      ...member,
      defaultModel: member.defaultModel || null,
      defaultEffort: member.defaultEffort || null,
    })),
    assignmentRules: rules.assignmentRules.map(({ tags: _tags, ...rule }) => ({
      ...rule,
      when: { tags: _tags },
    })),
    proposalRules: rules.proposalRules.map(({ tags, ...rule }) => ({ ...rule, when: { tags } })),
    modelRoutes: rules.modelRoutes.map(({ memberId, tags, ...route }) => ({
      ...route,
      when: { memberId: memberId || null, tags },
      effort: route.effort || null,
      // 「加一个备用模型」加出来还没选的那格不存
      fallbacks: route.fallbacks.filter((model) => model !== ''),
    })),
  };
}

function useDispatchRules() {
  const [rules, setRules] = useState<Rules>(EMPTY_RULES);
  const [loaded, setLoaded] = useState(false);
  const [problem, setProblem] = useState('');
  const [preflight, setPreflight] = useState<Preflight | null>(null);
  const waiters = useRef<((problem: string) => void)[]>([]);

  useEffect(() => {
    const off = window.fengApp.onPluginEvent((raw) => {
      const event = parseDispatchRulesStateEvent(raw);
      if (event === null) return;
      const state = event.state;
      if (state.rules !== undefined) setRules(rulesFrom(state.rules));
      if (state.op === 'get') setLoaded(true);
      if (state.op === 'preflight' && state.preflight !== undefined) {
        setPreflight(state.preflight as unknown as Preflight);
      }
      // 三处报错各带「没能…」开头说清是哪件事没做成，界面直接显示，不再统一套「没存上」。
      if (state.op === 'set') {
        const failed =
          state.error === undefined || state.error === '' ? '' : `没能保存：${state.error}`;
        setLoaded(true);
        setProblem(failed);
        waiters.current.shift()?.(failed);
      }
    });
    window.fengApp.dispatchRulesCommand({ op: 'get' }).catch((error: unknown) => {
      setProblem(`没能读到分工规则：${messageOf(error)}`);
      setLoaded(true);
    });
    return off;
  }, []);

  const save = useCallback(
    (next: Rules) =>
      new Promise<string>((resolve) => {
        waiters.current.push(resolve);
        window.fengApp
          .dispatchRulesCommand({ op: 'set', data: toBackend(next) })
          .catch((error: unknown) => {
            waiters.current = waiters.current.filter((waiter) => waiter !== resolve);
            resolve(`没能保存：${messageOf(error)}`);
          });
      }),
    [],
  );

  const check = useCallback((request: Record<string, unknown>) => {
    setProblem('');
    window.fengApp
      .dispatchRulesCommand({ op: 'preflight', request, running: {} })
      .catch((error: unknown) => {
        setProblem(`没能试算：${messageOf(error)}`);
      });
  }, []);

  return { rules, setRules, loaded, problem, setProblem, preflight, save, check };
}

/**
 * 「没点名时发给」：帮手小组里说话没 @ 谁时交给哪个成员，存在分工规则的 chatDefaultTarget。
 * 只列分工规则里开着的成员；已选的成员后来关了，照样列出来标「没开」，免得下拉显示成别人。
 * 改了当场存；没存上就退回原来的人，原因写在这一行下面。
 */
function ChatDefaultTargetRow({ state }: { readonly state: ReturnType<typeof useDispatchRules> }) {
  const [pending, setPending] = useState<string | null>(null);
  const [failure, setFailure] = useState('');
  const current = pending ?? state.rules.chatDefaultTarget;
  const enabled = state.rules.members
    .filter((member) => member.enabled && member.memberId !== '')
    .map((member) => member.memberId);
  const off = state.loaded && !enabled.includes(current);
  const ids = enabled.includes(current) ? enabled : [...enabled, current];

  async function choose(next: string): Promise<void> {
    if (next === state.rules.chatDefaultTarget) return;
    setPending(next);
    setFailure('');
    const problem = await state.save({ ...state.rules, chatDefaultTarget: next });
    setPending(null);
    if (problem === '') return;
    // 存规则的报错默认写在「先派给谁」那行下；这次是这一行没存上，挪到这一行说
    state.setProblem('');
    setFailure(`没能改成发给 ${memberName(next)}：${problem.replace(/^没能保存：/u, '')}`);
  }

  return (
    <div
      className="settings-group-row settings-field"
      data-settings-key="dispatch.chatDefaultTarget"
    >
      <div className="settings-field-text">
        <label className="settings-field-label" htmlFor="dispatch-chat-default">
          没点名时发给
        </label>
        <p className="settings-field-description" id="dispatch-chat-default-desc">
          在帮手小组里说话没 @ 谁，就交给它；@ 了谁就只发给谁
        </p>
        {off ? (
          <p className="settings-field-error" role="status">
            {memberName(current)}{' '}
            在分工规则里关着，没点名的话没人接：换一个，或在「看和改」里把它打开
          </p>
        ) : null}
        {failure === '' ? null : (
          <p className="settings-field-error" role="alert">
            {failure}
          </p>
        )}
      </div>
      <div className="settings-field-control">
        <select
          id="dispatch-chat-default"
          className="settings-control settings-control-select"
          aria-describedby="dispatch-chat-default-desc"
          value={current}
          disabled={!state.loaded || pending !== null}
          onChange={(event) => void choose(event.target.value)}
        >
          {ids.map((id) => (
            <option key={id} value={id}>
              {enabled.includes(id) || !state.loaded ? memberName(id) : `${memberName(id)}（没开）`}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}

/**
 * 分工规则里填模型的一格：填成员自己认的模型名，照原样交给成员。
 * 原值是模型服务里的模型（「服务编号/模型名」）时，那格下写成员不认、该怎么改。
 */
function MemberModelInput({
  value,
  placeholder,
  label,
  services,
  onChange,
}: {
  readonly value: string;
  readonly placeholder: string;
  /** 不在 label 里时给输入框的读屏名字。 */
  readonly label?: string;
  readonly services: ReturnType<typeof useModelChoices>['services'];
  readonly onChange: (value: string) => void;
}) {
  return (
    <>
      <input
        aria-label={label}
        value={value}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value.trim())}
      />
      {isServiceModel(value, services) ? (
        <span className="settings-field-description">{SERVICE_MODEL_WARNING}</span>
      ) : null}
    </>
  );
}

/** 分工规则「允许接活」下面那句：成员卡上的「在岗」也管派活，两处都开才有人接。 */
export const ENABLED_CROSS_NOTE = '成员卡上的「在岗」也管派活';

export function DispatchRules() {
  const enabledNoteId = useId();
  const { services: modelServices } = useModelChoices();
  const state = useDispatchRules();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Rules>(EMPTY_RULES);
  const [saving, setSaving] = useState(false);
  const [testText, setTestText] = useState('');
  const [testMember, setTestMember] = useState('');

  // 打开时草稿取存好的那份；开着时后端又推来规则，没动过的跟着换，改到一半的不冲掉。
  const base = useRef<Rules>(EMPTY_RULES);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (!open) {
      wasOpen.current = false;
      return;
    }
    const incoming = state.rules;
    const previous = base.current;
    const reopened = !wasOpen.current;
    setDraft((current) =>
      reopened ? incoming : draftAfterRulesChange(current, previous, incoming),
    );
    base.current = incoming;
    wasOpen.current = true;
  }, [open, state.rules]);

  const members = useMemo(
    () => draft.members.map((member) => member.memberId).filter(Boolean),
    [draft.members],
  );
  const mainMembers = useMemo(
    () =>
      draft.members
        .filter((member) => member.tier === 'main')
        .map((member) => member.memberId)
        .filter(Boolean),
    [draft.members],
  );
  const patchMember = (index: number, patch: Partial<MemberRule>): void =>
    setDraft((current) => ({
      ...current,
      members: current.members.map((item, at) => (at === index ? { ...item, ...patch } : item)),
    }));
  const patchProposal = (index: number, patch: Partial<ProposalRule>): void =>
    setDraft((current) => ({
      ...current,
      proposalRules: current.proposalRules.map((item, at) =>
        at === index ? { ...item, ...patch } : item,
      ),
    }));
  const dirty = JSON.stringify(draft) !== JSON.stringify(state.rules);

  async function save(): Promise<void> {
    setSaving(true);
    const problem = await state.save(draft);
    setSaving(false);
    state.setProblem(problem);
    if (problem === '') setOpen(false);
  }

  return (
    <section className="settings-group dispatch-rules" data-group="分工规则">
      <h2 className="settings-group-title">分工规则</h2>
      <ChatDefaultTargetRow state={state} />
      <div className="settings-group-row settings-field" data-settings-key="dispatch.rules">
        <div className="settings-field-text">
          <span className="settings-field-label">先派给谁、用哪个模型</span>
          <p className="settings-field-description">
            {state.loaded
              ? '按任务标签挑成员，再按成员和标签选模型；能先试算一件活会派给谁'
              : '正在读…'}
          </p>
          {state.problem === '' ? null : (
            <p className="settings-field-error" role="alert">
              {state.problem}
            </p>
          )}
        </div>
        <div className="settings-field-control">
          <button
            type="button"
            className="btn"
            disabled={!state.loaded}
            onClick={() => setOpen(true)}
          >
            看和改
          </button>
        </div>
      </div>
      {open ? (
        <Dialog.Root
          open
          onOpenChange={(next) => {
            if (!next && !saving) setOpen(false);
          }}
        >
          <Dialog.Portal>
            <Dialog.Overlay className="dialog-overlay" />
            <Dialog.Content className="dialog dispatch-rules-dialog" aria-describedby={undefined}>
              <Dialog.Title className="dialog-title">分工规则</Dialog.Title>
              <details open>
                <summary>谁主持主会话</summary>
                <label>
                  主持主会话的成员
                  <select
                    value={draft.mainSession}
                    onChange={(event) =>
                      setDraft((current) => ({ ...current, mainSession: event.target.value }))
                    }
                  >
                    <option value={BUTLER}>风</option>
                    {mainMembers.map((member) => (
                      <option key={member} value={member}>
                        {memberName(member)}
                      </option>
                    ))}
                  </select>
                </label>
                <p className="settings-field-description">
                  主持主会话的成员负责定方向、派活和检查，也能直接处理；哪家主力的命令行没装，它那摊活归它。
                </p>
              </details>
              <details open>
                <summary>成员擅长什么</summary>
                <p className="settings-field-description">{MEMBER_MODEL_NOTE}</p>
                {TIERS.map(([tier, title, note]) => (
                  <div className="dispatch-tier" key={tier}>
                    <h3 className="dispatch-tier-title">{title}</h3>
                    <p className="settings-field-description">{note}</p>
                    {draft.members.map((member, index) =>
                      member.tier !== tier ? null : (
                        <div className="dispatch-rule-card" key={member.memberId || index}>
                          <label>
                            成员
                            <input value={memberName(member.memberId)} readOnly />
                          </label>
                          <label>
                            擅长
                            <input
                              value={member.strengths}
                              onChange={(event) =>
                                setDraft((current) => ({
                                  ...current,
                                  members: current.members.map((item, at) =>
                                    at === index
                                      ? { ...item, strengths: event.target.value }
                                      : item,
                                  ),
                                }))
                              }
                            />
                          </label>
                          <label>
                            任务标签
                            <input
                              value={tagNames(member.tags, draft.taskTags)}
                              onChange={(event) =>
                                setDraft((current) => ({
                                  ...current,
                                  members: current.members.map((item, at) =>
                                    at === index
                                      ? {
                                          ...item,
                                          tags: tagIds(event.target.value, current.taskTags),
                                        }
                                      : item,
                                  ),
                                }))
                              }
                            />
                          </label>
                          <div className="dispatch-rule-grid">
                            <label>
                              默认模型
                              <MemberModelInput
                                value={member.defaultModel}
                                placeholder="交给成员默认"
                                services={modelServices}
                                onChange={(next) =>
                                  setDraft((current) => ({
                                    ...current,
                                    members: current.members.map((item, at) =>
                                      at === index ? { ...item, defaultModel: next } : item,
                                    ),
                                  }))
                                }
                              />
                            </label>
                            <label>
                              默认思考程度
                              <select
                                value={normalizeEffort(member.defaultEffort)}
                                onChange={(event) =>
                                  setDraft((current) => ({
                                    ...current,
                                    members: current.members.map((item, at) =>
                                      at === index
                                        ? { ...item, defaultEffort: event.target.value }
                                        : item,
                                    ),
                                  }))
                                }
                              >
                                <option value="">不指定</option>
                                {THINKING_LEVELS.map((level) => (
                                  <option key={level} value={level}>
                                    {THINKING_LEVEL_LABELS[level]}
                                  </option>
                                ))}
                              </select>
                            </label>
                          </div>
                          <div>
                            <label className="dispatch-check">
                              <input
                                type="checkbox"
                                aria-describedby={`${enabledNoteId}-${String(index)}`}
                                checked={member.enabled}
                                onChange={(event) =>
                                  setDraft((current) => ({
                                    ...current,
                                    members: current.members.map((item, at) =>
                                      at === index
                                        ? { ...item, enabled: event.target.checked }
                                        : item,
                                    ),
                                  }))
                                }
                              />
                              允许接活
                            </label>
                            <p
                              className="settings-field-description"
                              id={`${enabledNoteId}-${String(index)}`}
                            >
                              {ENABLED_CROSS_NOTE}
                            </p>
                          </div>
                          <label className="dispatch-check">
                            <input
                              type="checkbox"
                              checked={member.keepSession}
                              onChange={(event) =>
                                setDraft((current) => ({
                                  ...current,
                                  members: current.members.map((item, at) =>
                                    at === index
                                      ? { ...item, keepSession: event.target.checked }
                                      : item,
                                  ),
                                }))
                              }
                            />
                            优先接着同一对话
                          </label>
                          {member.tier === 'main' ? (
                            <label className="dispatch-check">
                              <input
                                type="checkbox"
                                checked={member.allowSameVendorSubSessions}
                                onChange={(event) =>
                                  patchMember(index, {
                                    allowSameVendorSubSessions: event.target.checked,
                                  })
                                }
                              />
                              允许它自己开同一家模型的子对话分头干
                            </label>
                          ) : null}
                        </div>
                      ),
                    )}
                  </div>
                ))}
              </details>
              <details>
                <summary>任务标签</summary>
                {draft.taskTags.map((tag, index) => (
                  <div className="dispatch-rule-card" key={tag.id || index}>
                    <label>
                      名称
                      <input
                        value={tag.name}
                        onChange={(event) =>
                          setDraft((current) => ({
                            ...current,
                            taskTags: current.taskTags.map((item, at) =>
                              at === index ? { ...item, name: event.target.value } : item,
                            ),
                          }))
                        }
                      />
                    </label>
                    <label>
                      关键词
                      <input
                        value={tag.keywords.join('、')}
                        onChange={(event) =>
                          setDraft((current) => ({
                            ...current,
                            taskTags: current.taskTags.map((item, at) =>
                              at === index
                                ? {
                                    ...item,
                                    keywords: event.target.value
                                      .split(/[、,]/)
                                      .map((keyword) => keyword.trim())
                                      .filter(Boolean),
                                  }
                                : item,
                            ),
                          }))
                        }
                      />
                    </label>
                    <button
                      type="button"
                      className="link-btn"
                      onClick={() =>
                        setDraft((current) => ({
                          ...current,
                          taskTags: current.taskTags.filter((_item, at) => at !== index),
                        }))
                      }
                    >
                      删掉
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  className="btn"
                  onClick={() =>
                    setDraft((current) => ({
                      ...current,
                      taskTags: [
                        ...current.taskTags,
                        { id: `tag-${Date.now()}`, name: '', keywords: [] },
                      ],
                    }))
                  }
                >
                  加标签
                </button>
              </details>
              <details>
                <summary>先派给谁</summary>
                {draft.assignmentRules.map((rule, index) => (
                  <div className="dispatch-rule-card" key={rule.id || index}>
                    <label>
                      命中标签
                      <input
                        value={tagNames(rule.tags, draft.taskTags)}
                        onChange={(event) =>
                          setDraft((current) => ({
                            ...current,
                            assignmentRules: current.assignmentRules.map((item, at) =>
                              at === index
                                ? { ...item, tags: tagIds(event.target.value, current.taskTags) }
                                : item,
                            ),
                          }))
                        }
                      />
                    </label>
                    <fieldset>
                      <legend>成员先后</legend>
                      {members.map((member) => (
                        <label className="dispatch-check" key={member}>
                          <input
                            type="checkbox"
                            checked={rule.prefer.includes(member)}
                            onChange={(event) =>
                              setDraft((current) => ({
                                ...current,
                                assignmentRules: current.assignmentRules.map((item, at) =>
                                  at === index
                                    ? {
                                        ...item,
                                        prefer: event.target.checked
                                          ? [...item.prefer, member]
                                          : item.prefer.filter((id) => id !== member),
                                      }
                                    : item,
                                ),
                              }))
                            }
                          />
                          {memberName(member)}
                        </label>
                      ))}
                    </fieldset>
                    <label className="dispatch-check">
                      <input
                        type="checkbox"
                        checked={rule.exclusive}
                        onChange={(event) =>
                          setDraft((current) => ({
                            ...current,
                            assignmentRules: current.assignmentRules.map((item, at) =>
                              at === index ? { ...item, exclusive: event.target.checked } : item,
                            ),
                          }))
                        }
                      />
                      只给这些成员
                    </label>
                    <button
                      type="button"
                      className="link-btn"
                      onClick={() =>
                        setDraft((current) => ({
                          ...current,
                          assignmentRules: current.assignmentRules.filter(
                            (_item, at) => at !== index,
                          ),
                        }))
                      }
                    >
                      删掉
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  className="btn"
                  onClick={() =>
                    setDraft((current) => ({
                      ...current,
                      assignmentRules: [
                        ...current.assignmentRules,
                        {
                          id: `rule-${Date.now()}`,
                          tags: [],
                          prefer: [],
                          exclusive: false,
                          enabled: true,
                        },
                      ],
                    }))
                  }
                >
                  加规则
                </button>
              </details>
              <details>
                <summary>出方案时几家各出一份</summary>
                <p className="settings-field-description">
                  命中这些标签的活，先让选中的几家主力各出一份，再由整合的那家合成一份交给你；命令行没装的跳过，只剩一家就按普通派活走。
                </p>
                {draft.proposalRules.map((rule, index) => (
                  <div className="dispatch-rule-card" key={rule.id || index}>
                    <label>
                      命中标签
                      <input
                        value={tagNames(rule.tags, draft.taskTags)}
                        onChange={(event) =>
                          patchProposal(index, { tags: tagIds(event.target.value, draft.taskTags) })
                        }
                      />
                    </label>
                    <fieldset>
                      <legend>出稿的</legend>
                      {mainMembers.map((member) => (
                        <label className="dispatch-check" key={member}>
                          <input
                            type="checkbox"
                            checked={rule.drafters.includes(member)}
                            onChange={(event) =>
                              patchProposal(index, {
                                drafters: event.target.checked
                                  ? [...rule.drafters, member]
                                  : rule.drafters.filter((id) => id !== member),
                              })
                            }
                          />
                          {memberName(member)}
                        </label>
                      ))}
                    </fieldset>
                    <label>
                      整合的
                      <select
                        value={rule.integrator}
                        onChange={(event) =>
                          patchProposal(index, { integrator: event.target.value })
                        }
                      >
                        {mainMembers.map((member) => (
                          <option key={member} value={member}>
                            {memberName(member)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="dispatch-check">
                      <input
                        type="checkbox"
                        checked={rule.enabled}
                        onChange={(event) =>
                          patchProposal(index, { enabled: event.target.checked })
                        }
                      />
                      开着
                    </label>
                    <button
                      type="button"
                      className="link-btn"
                      onClick={() =>
                        setDraft((current) => ({
                          ...current,
                          proposalRules: current.proposalRules.filter((_item, at) => at !== index),
                        }))
                      }
                    >
                      删掉
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  className="btn"
                  disabled={mainMembers.length < 2}
                  onClick={() =>
                    setDraft((current) => ({
                      ...current,
                      proposalRules: [
                        ...current.proposalRules,
                        {
                          id: `proposal-${Date.now()}`,
                          tags: [],
                          drafters: mainMembers.slice(0, 2),
                          integrator: mainMembers.includes(current.mainSession)
                            ? current.mainSession
                            : (mainMembers[0] ?? ''),
                          enabled: false,
                        },
                      ],
                    }))
                  }
                >
                  加一条
                </button>
              </details>
              <details>
                <summary>按任务选模型</summary>
                <p className="settings-field-description">{MEMBER_MODEL_NOTE}</p>
                {draft.modelRoutes.map((route, index) => (
                  <div className="dispatch-rule-card" key={route.id || index}>
                    <label>
                      成员
                      <select
                        value={route.memberId}
                        onChange={(event) =>
                          setDraft((current) => ({
                            ...current,
                            modelRoutes: current.modelRoutes.map((item, at) =>
                              at === index ? { ...item, memberId: event.target.value } : item,
                            ),
                          }))
                        }
                      >
                        <option value="">所有成员</option>
                        {members.map((member) => (
                          <option key={member} value={member}>
                            {memberName(member)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      命中标签
                      <input
                        value={tagNames(route.tags, draft.taskTags)}
                        onChange={(event) =>
                          setDraft((current) => ({
                            ...current,
                            modelRoutes: current.modelRoutes.map((item, at) =>
                              at === index
                                ? { ...item, tags: tagIds(event.target.value, current.taskTags) }
                                : item,
                            ),
                          }))
                        }
                      />
                    </label>
                    <div className="dispatch-rule-grid">
                      <label>
                        模型
                        <MemberModelInput
                          value={route.model}
                          placeholder="不指定"
                          services={modelServices}
                          onChange={(next) =>
                            setDraft((current) => ({
                              ...current,
                              modelRoutes: current.modelRoutes.map((item, at) =>
                                at === index ? { ...item, model: next } : item,
                              ),
                            }))
                          }
                        />
                      </label>
                      {/* 思考程度和设置页「模型服务」那一项同一套八档名字；空着跟设置里定的走，后端照旧按成员认的档换。 */}
                      <label>
                        思考程度
                        <select
                          value={normalizeEffort(route.effort)}
                          onChange={(event) =>
                            setDraft((current) => ({
                              ...current,
                              modelRoutes: current.modelRoutes.map((item, at) =>
                                at === index ? { ...item, effort: event.target.value } : item,
                              ),
                            }))
                          }
                        >
                          <option value="">不指定</option>
                          {THINKING_LEVELS.map((level) => (
                            <option key={level} value={level}>
                              {THINKING_LEVEL_LABELS[level]}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                    <fieldset>
                      <legend>备用模型</legend>
                      {route.fallbacks.map((fallback, slot) => (
                        // 备用模型按先后试，同一个名字可能填两遍：按位置区分
                        <div key={slot}>
                          <MemberModelInput
                            value={fallback}
                            placeholder="不指定"
                            label={`第 ${String(slot + 1)} 个备用模型`}
                            services={modelServices}
                            onChange={(next) =>
                              setDraft((current) => ({
                                ...current,
                                modelRoutes: current.modelRoutes.map((item, at) =>
                                  at === index
                                    ? {
                                        ...item,
                                        fallbacks: item.fallbacks.map((entry, place) =>
                                          place === slot ? next : entry,
                                        ),
                                      }
                                    : item,
                                ),
                              }))
                            }
                          />
                          <button
                            type="button"
                            className="link-btn"
                            onClick={() =>
                              setDraft((current) => ({
                                ...current,
                                modelRoutes: current.modelRoutes.map((item, at) =>
                                  at === index
                                    ? {
                                        ...item,
                                        fallbacks: item.fallbacks.filter(
                                          (_entry, place) => place !== slot,
                                        ),
                                      }
                                    : item,
                                ),
                              }))
                            }
                          >
                            去掉
                          </button>
                        </div>
                      ))}
                      <button
                        type="button"
                        className="link-btn"
                        onClick={() =>
                          setDraft((current) => ({
                            ...current,
                            modelRoutes: current.modelRoutes.map((item, at) =>
                              at === index ? { ...item, fallbacks: [...item.fallbacks, ''] } : item,
                            ),
                          }))
                        }
                      >
                        加一个备用模型
                      </button>
                    </fieldset>
                    <button
                      type="button"
                      className="link-btn"
                      onClick={() =>
                        setDraft((current) => ({
                          ...current,
                          modelRoutes: current.modelRoutes.filter((_item, at) => at !== index),
                        }))
                      }
                    >
                      删掉
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  className="btn"
                  onClick={() =>
                    setDraft((current) => ({
                      ...current,
                      modelRoutes: [
                        ...current.modelRoutes,
                        {
                          id: `route-${Date.now()}`,
                          memberId: '',
                          tags: [],
                          model: '',
                          effort: '',
                          fallbacks: [],
                          enabled: true,
                        },
                      ],
                    }))
                  }
                >
                  加一条
                </button>
              </details>
              <details>
                <summary>默认先后与上限</summary>
                <label>
                  默认成员先后
                  <input
                    value={draft.defaultMemberOrder.map(memberName).join('、')}
                    onChange={(event) =>
                      setDraft((current) => ({
                        ...current,
                        defaultMemberOrder: memberIds(event.target.value),
                      }))
                    }
                  />
                </label>
                <div className="dispatch-rule-grid">
                  <label>
                    每件任务说明最多几个字
                    <input
                      type="number"
                      min={1}
                      value={draft.limits.cardMaxChars}
                      onChange={(event) =>
                        setDraft((current) => ({
                          ...current,
                          limits: { ...current.limits, cardMaxChars: Number(event.target.value) },
                        }))
                      }
                    />
                  </label>
                  <label>
                    最多步骤
                    <input
                      type="number"
                      min={1}
                      value={draft.limits.stepLimit}
                      onChange={(event) =>
                        setDraft((current) => ({
                          ...current,
                          limits: { ...current.limits, stepLimit: Number(event.target.value) },
                        }))
                      }
                    />
                  </label>
                  <label>
                    全部成员同时最多干几件
                    <input
                      type="number"
                      min={1}
                      value={draft.limits.totalMaxConcurrent}
                      onChange={(event) =>
                        setDraft((current) => ({
                          ...current,
                          limits: {
                            ...current.limits,
                            totalMaxConcurrent: Number(event.target.value),
                          },
                        }))
                      }
                    />
                  </label>
                </div>
                <p className="settings-field-description">
                  每个成员各自「同时最多干几件」在「成员」里改，这里只管全部加起来的上限。
                </p>
              </details>
              <details open>
                <summary>试试会派给谁</summary>
                <label>
                  试一件活
                  <textarea
                    value={testText}
                    onChange={(event) => setTestText(event.target.value)}
                    placeholder="写下要做的事，看会派给谁"
                  />
                </label>
                <label>
                  点名成员
                  <select
                    value={testMember}
                    onChange={(event) => setTestMember(event.target.value)}
                  >
                    <option value="">按规则挑</option>
                    {members.map((member) => (
                      <option key={member} value={member}>
                        {memberName(member)}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  className="btn"
                  disabled={!state.loaded || dirty}
                  onClick={() =>
                    state.check({ text: testText, ...(testMember ? { memberId: testMember } : {}) })
                  }
                >
                  试算
                </button>
                {dirty ? (
                  <p className="settings-field-description">先存好，再按存好的规则试算。</p>
                ) : null}
                {state.preflight === null ? null : (
                  <div className="dispatch-preflight" role="status">
                    <strong>{state.preflight.ok ? '可以派' : '不能派'}</strong>
                    <span>
                      {state.preflight.plan.memberId === null
                        ? '没有成员'
                        : memberName(state.preflight.plan.memberId)}
                      {state.preflight.plan.model ? ` · ${state.preflight.plan.model}` : ''}
                      {state.preflight.plan.queued ? ' · 排队' : ''}
                    </span>
                    {[...state.preflight.blockers, ...state.preflight.problems].map((problem) => (
                      <p key={problem}>{problem}</p>
                    ))}
                    {state.preflight.plan.reasons.map((reason) => (
                      <p key={reason}>{reason}</p>
                    ))}
                  </div>
                )}
              </details>
              <footer className="dialog-actions">
                {state.problem === '' ? (
                  <span>{dirty ? '有没存的改动' : '已和存好的一致'}</span>
                ) : (
                  <span role="alert">{state.problem}</span>
                )}
                <button
                  type="button"
                  className="btn"
                  disabled={saving}
                  onClick={() => setOpen(false)}
                >
                  先不改
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={saving || !dirty}
                  onClick={() => void save()}
                >
                  {saving ? '正在存…' : '存好'}
                </button>
              </footer>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      ) : null}
    </section>
  );
}
