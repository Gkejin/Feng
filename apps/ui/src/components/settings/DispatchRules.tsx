import { Dialog } from '@host';
import { parseDispatchRulesStateEvent } from '@feng/contracts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import './dispatch-rules.css';

interface TaskTag {
  id: string;
  name: string;
  keywords: string[];
}
type MemberTier = 'main' | 'swarm';
interface MemberRule {
  memberId: string;
  /** main 是三家主力，swarm 是辅助蜂群；后端按成员编号补默认。 */
  tier: MemberTier;
  /** 主力能不能给自己开同厂商模型的子会话，默认不能。 */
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
const TIERS: readonly (readonly [MemberTier, string, string])[] = [
  ['main', '主力', '三家主力按职责接活，也能当主会话'],
  ['swarm', '辅助蜂群', '只接调研、查资料、局部的杂活；活要拆小，一轮做完验过再派下一轮'],
];

const EMPTY_RULES: Rules = {
  mainSession: BUTLER,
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
    })),
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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
      if (state.op === 'set') {
        setLoaded(true);
        setProblem(state.error ?? '');
        waiters.current.shift()?.(state.error ?? '');
      }
    });
    window.fengApp.dispatchRulesCommand({ op: 'get' }).catch((error: unknown) => {
      setProblem(messageOf(error));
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
            resolve(messageOf(error));
          });
      }),
    [],
  );

  const check = useCallback((request: Record<string, unknown>) => {
    setProblem('');
    window.fengApp
      .dispatchRulesCommand({ op: 'preflight', request, running: {} })
      .catch((error: unknown) => {
        setProblem(messageOf(error));
      });
  }, []);

  return { rules, setRules, loaded, problem, setProblem, preflight, save, check };
}

export function DispatchRules() {
  const state = useDispatchRules();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Rules>(EMPTY_RULES);
  const [saving, setSaving] = useState(false);
  const [testText, setTestText] = useState('');
  const [testMember, setTestMember] = useState('');

  useEffect(() => {
    if (open) setDraft(state.rules);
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
    <section className="settings-group dispatch-rules" data-group="派活规则">
      <h2 className="settings-group-title">派活规则</h2>
      <div className="settings-group-row settings-field" data-settings-key="dispatch.rules">
        <div className="settings-field-text">
          <span className="settings-field-label">先派给谁、用哪个模型</span>
          <p className="settings-field-description">
            按任务标签挑成员，再按成员和标签选模型；每次派活前先预检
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
              <Dialog.Title className="dialog-title">派活规则</Dialog.Title>
              <details open>
                <summary>谁当主会话</summary>
                <label>
                  主会话
                  <select
                    value={draft.mainSession}
                    onChange={(event) =>
                      setDraft((current) => ({ ...current, mainSession: event.target.value }))
                    }
                  >
                    <option value={BUTLER}>风的管家</option>
                    {mainMembers.map((member) => (
                      <option key={member} value={member}>
                        {member}
                      </option>
                    ))}
                  </select>
                </label>
                <p className="settings-field-description">
                  你只跟主会话对接：它定方向、调度，也亲自干活；哪家主力没装，它那摊活归主会话。
                </p>
              </details>
              <details open>
                <summary>成员擅长什么</summary>
                {TIERS.map(([tier, title, note]) => (
                  <div className="dispatch-tier" key={tier}>
                    <h3 className="dispatch-tier-title">{title}</h3>
                    <p className="settings-field-description">{note}</p>
                    {draft.members.map((member, index) =>
                      member.tier !== tier ? null : (
                        <div className="dispatch-rule-card" key={member.memberId || index}>
                          <label>
                            成员
                            <input value={member.memberId} readOnly />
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
                              value={member.tags.join('、')}
                              onChange={(event) =>
                                setDraft((current) => ({
                                  ...current,
                                  members: current.members.map((item, at) =>
                                    at === index
                                      ? {
                                          ...item,
                                          tags: event.target.value
                                            .split(/[、,]/)
                                            .map((tag) => tag.trim())
                                            .filter(Boolean),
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
                              <input
                                value={member.defaultModel}
                                placeholder="交给成员默认"
                                onChange={(event) =>
                                  setDraft((current) => ({
                                    ...current,
                                    members: current.members.map((item, at) =>
                                      at === index
                                        ? { ...item, defaultModel: event.target.value }
                                        : item,
                                    ),
                                  }))
                                }
                              />
                            </label>
                            <label>
                              默认强度
                              <input
                                value={member.defaultEffort}
                                placeholder="不指定"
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
                              />
                            </label>
                          </div>
                          <label className="dispatch-check">
                            <input
                              type="checkbox"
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
                            优先接着同一会话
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
                              允许给自己开同一家模型的子会话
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
                        value={rule.tags.join('、')}
                        onChange={(event) =>
                          setDraft((current) => ({
                            ...current,
                            assignmentRules: current.assignmentRules.map((item, at) =>
                              at === index
                                ? {
                                    ...item,
                                    tags: event.target.value
                                      .split(/[、,]/)
                                      .map((tag) => tag.trim())
                                      .filter(Boolean),
                                  }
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
                          {member}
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
                  命中这些标签的活，先让选中的几家主力各出一份，再由整合的那家合成一份交给你；没装的跳过，只剩一家就按普通派活走。
                </p>
                {draft.proposalRules.map((rule, index) => (
                  <div className="dispatch-rule-card" key={rule.id || index}>
                    <label>
                      命中标签
                      <input
                        value={rule.tags.join('、')}
                        onChange={(event) =>
                          patchProposal(index, {
                            tags: event.target.value
                              .split(/[、,]/)
                              .map((tag) => tag.trim())
                              .filter(Boolean),
                          })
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
                          {member}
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
                            {member}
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
                <summary>模型路由</summary>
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
                          <option key={member}>{member}</option>
                        ))}
                      </select>
                    </label>
                    <label>
                      命中标签
                      <input
                        value={route.tags.join('、')}
                        onChange={(event) =>
                          setDraft((current) => ({
                            ...current,
                            modelRoutes: current.modelRoutes.map((item, at) =>
                              at === index
                                ? {
                                    ...item,
                                    tags: event.target.value
                                      .split(/[、,]/)
                                      .map((tag) => tag.trim())
                                      .filter(Boolean),
                                  }
                                : item,
                            ),
                          }))
                        }
                      />
                    </label>
                    <div className="dispatch-rule-grid">
                      <label>
                        模型
                        <input
                          value={route.model}
                          onChange={(event) =>
                            setDraft((current) => ({
                              ...current,
                              modelRoutes: current.modelRoutes.map((item, at) =>
                                at === index ? { ...item, model: event.target.value } : item,
                              ),
                            }))
                          }
                        />
                      </label>
                      <label>
                        强度
                        <input
                          value={route.effort}
                          onChange={(event) =>
                            setDraft((current) => ({
                              ...current,
                              modelRoutes: current.modelRoutes.map((item, at) =>
                                at === index ? { ...item, effort: event.target.value } : item,
                              ),
                            }))
                          }
                        />
                      </label>
                    </div>
                    <label>
                      备用模型
                      <input
                        value={route.fallbacks.join('、')}
                        onChange={(event) =>
                          setDraft((current) => ({
                            ...current,
                            modelRoutes: current.modelRoutes.map((item, at) =>
                              at === index
                                ? {
                                    ...item,
                                    fallbacks: event.target.value
                                      .split(/[、,]/)
                                      .map((model) => model.trim())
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
                  加路由
                </button>
              </details>
              <details>
                <summary>默认先后与上限</summary>
                <label>
                  默认成员先后
                  <input
                    value={draft.defaultMemberOrder.join('、')}
                    onChange={(event) =>
                      setDraft((current) => ({
                        ...current,
                        defaultMemberOrder: event.target.value
                          .split(/[、,]/)
                          .map((member) => member.trim())
                          .filter(Boolean),
                      }))
                    }
                  />
                </label>
                <div className="dispatch-rule-grid">
                  <label>
                    任务卡最多字数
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
                    总并发上限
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
                  成员各自并发上限在「成员」里改，这里只改总上限。
                </p>
              </details>
              <details open>
                <summary>派活前预检</summary>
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
                      <option key={member}>{member}</option>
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
                  预检
                </button>
                {dirty ? (
                  <p className="settings-field-description">先存好，再按存好的规则预检。</p>
                ) : null}
                {state.preflight === null ? null : (
                  <div className="dispatch-preflight" role="status">
                    <strong>{state.preflight.ok ? '可以派' : '不能派'}</strong>
                    <span>
                      {state.preflight.plan.memberId ?? '没有成员'}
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
                  <span role="alert">没存上：{state.problem}</span>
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
