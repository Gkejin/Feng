import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  parseMemoryStateEvent,
  type DispatchConfigView,
  type DispatchMemberView,
  type MemberHealthReportView,
  type DispatchStateView,
  type MemoryClientStatus,
  type MemorySyncResult,
} from '@feng/contracts';
import {
  dispatchSaveFailureMessage,
  healthRowOf,
  installedState,
  memberDescription,
  needsLogin,
  REGISTRY_MEMBERS,
  TIER_TITLE,
  type RegistryMember,
} from './member-registry';
import { FengMagpie } from './FengMagpie';
import { FengMcp } from './FengMcp';
import { FengRules } from './FengRules';
import { GeminiWeb } from './GeminiWeb';
import { memberRoleText, useMainSession } from './main-session';
import { MemorySyncClients } from '../memory/MemorySyncClients';
import { messageOf } from '@host';

interface Props {
  readonly deepLinkId: string | null;
  readonly onOpenLogin: (member: 'claude' | 'codex') => void;
}

/** 成员注册表与并发设置都读写派活配置.json，应用不另存一份。 */
export function DispatchMembers({ deepLinkId, onOpenLogin }: Props) {
  // 风打开的 Marvis 才带调试端口，风才能帮你自动点确认卡；结果由插件发成通知。
  const [openingMarvis, setOpeningMarvis] = useState(false);
  const [saving, setSaving] = useState(false);
  const [stopping, setStopping] = useState(false);
  const savingRef = useRef(false);
  const [config, setConfig] = useState<DispatchConfigView | null>(null);
  const [error, setError] = useState('');
  const [saveFailure, setSaveFailure] = useState<{ name: string; message: string } | null>(null);
  const [installHelp, setInstallHelp] = useState('');
  const [addOpen, setAddOpen] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<{
    id: string;
    name: string;
    runningCount: number;
  } | null>(null);
  const [removedNotice, setRemovedNotice] = useState<{ id: string; name: string } | null>(null);
  const [runningSessions, setRunningSessions] = useState<
    readonly { sessionId: string; memberId: string; status?: string }[]
  >([]);
  const [memoryClients, setMemoryClients] = useState<readonly MemoryClientStatus[]>([]);
  const [memorySync, setMemorySync] = useState<MemorySyncResult | null>(null);
  const [memoryError, setMemoryError] = useState('');
  const configRequest = useRef(0);
  const mainSession = useMainSession();

  useEffect(() => {
    let active = true;
    const off = window.fengApp.onPluginEvent((event: Record<string, unknown>) => {
      const parsed = parseMemoryStateEvent(event);
      if (parsed?.pluginId !== 'memory' || !active) return;
      const state = parsed.state;
      if (state.clients !== undefined) setMemoryClients(state.clients);
      else if (state.sync?.clients !== undefined) setMemoryClients(state.sync.clients);
      if (state.sync !== undefined) setMemorySync(state.sync);
    });
    // ready 可能在本页挂载前已经发过；用同一个 clients 命令补一次当前快照。
    void window.fengApp.memoryCommand({ op: 'clients' }).catch((cause: unknown) => {
      if (active) setMemoryError(messageOf(cause));
    });
    return () => {
      active = false;
      off();
    };
  }, []);

  useEffect(() => {
    let active = true;
    const requestId = ++configRequest.current;
    void window.fengApp
      .getDispatchConfig()
      .then((view) => {
        if (active && requestId === configRequest.current) {
          setConfig(view);
          setError(view.error);
        }
      })
      .catch((cause: unknown) => {
        if (active) {
          setError(messageOf(cause));
        }
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    return window.fengApp.onDispatchState((state: DispatchStateView) => {
      const counts: Record<string, number> = {};
      for (const session of state.runningSessions) {
        if (session.status === 'closed') continue;
        counts[session.memberId] = (counts[session.memberId] ?? 0) + 1;
      }
      setRunningSessions(state.runningSessions);
      setConfig((current) =>
        current === null
          ? current
          : {
              ...current,
              members: current.members.map((member) => ({
                ...member,
                runningCount: counts[member.id] ?? 0,
              })),
            },
      );
    });
  }, []);

  useEffect(() => {
    return window.fengApp.onDispatchConfig((view) => {
      if (view.error !== '') return;
      configRequest.current += 1;
      setConfig((current) =>
        current === null
          ? view
          : {
              ...current,
              health: view.health,
              duty: view.duty,
              members: view.members.map((member) => {
                const previous = current.members.find((candidate) => candidate.id === member.id);
                return previous === undefined
                  ? member
                  : { ...member, runningCount: previous.runningCount };
              }),
            },
      );
    });
  }, []);

  const apply = async (
    next: Parameters<typeof window.fengApp.patchDispatchMember>[0],
  ): Promise<boolean> => {
    // 上一笔还没存完就不接下一笔：连点开关、连点加成员都只算一次。
    if (savingRef.current) return false;
    savingRef.current = true;
    setSaving(true);
    setError('');
    setSaveFailure(null);
    try {
      const view = await window.fengApp.patchDispatchMember(next);
      if (view.error === '') {
        setConfig(view);
        setError('');
        return true;
      }
      console.error('派活配置写入失败', view.error);
      setSaveFailure({ name: next.name, message: dispatchSaveFailureMessage(view.error) });
      return false;
    } catch (cause: unknown) {
      console.error('派活配置写入失败', cause);
      // 控件只跟配置快照，失败时不动本地值，因此保持原值。
      setSaveFailure({ name: next.name, message: dispatchSaveFailureMessage(cause) });
      return false;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const removeMember = async (member: RegistryMember): Promise<void> => {
    const ok = await apply({ name: member.name, id: member.id, removeExecutionMember: true });
    if (ok) {
      setRemoveTarget(null);
      setRemovedNotice({ id: member.id, name: member.name });
    }
  };

  const requestRemove = (member: RegistryMember, runningCount: number): void => {
    setRemovedNotice(null);
    if (runningCount > 0) setRemoveTarget({ id: member.id, name: member.name, runningCount });
    else void removeMember(member);
  };

  const stopAndRemove = async (): Promise<void> => {
    if (removeTarget === null) return;
    const sessions = runningSessions.filter(
      (session) => session.memberId === removeTarget.id && session.status !== 'closed',
    );
    try {
      for (const session of sessions) {
        await window.fengApp.acpCommand({
          op: 'close',
          payload: { sessionId: session.sessionId },
        });
      }
    } catch (cause: unknown) {
      setSaveFailure({
        name: removeTarget.name,
        message: messageOf(cause),
      });
      return;
    }
    const member = REGISTRY_MEMBERS.find((entry) => entry.id === removeTarget.id) ?? {
      id: removeTarget.id,
      name: removeTarget.name,
      seal: removeTarget.name.slice(0, 1),
      role: '',
      tier: '辅助蜂群' as const,
      duty: '帮忙接拆细的小活',
      color: 'var(--c-member-6)',
    };
    await removeMember(member);
  };

  const readFailure = error !== '' ? error : (config?.error ?? '');
  const members = readFailure === '' ? (config?.members ?? []) : [];
  const checkedAtText =
    config?.health === null || config?.health === undefined
      ? ''
      : new Date(config.health.checkedAt).toLocaleTimeString('zh-CN', {
          hour: '2-digit',
          minute: '2-digit',
        });

  return (
    <section className="settings-group" data-group="成员">
      <h2 className="settings-group-title">成员</h2>
      {checkedAtText === '' ? null : (
        <p className="settings-member-health-time">体检于 {checkedAtText} 完成</p>
      )}
      {removedNotice === null ? null : (
        <div className="settings-member-removed-notice" role="status">
          <span>已把{removedNotice.name}移出帮手</span>
          <button
            type="button"
            className="link-btn"
            onClick={() => {
              void apply({
                name: removedNotice.name,
                id: removedNotice.id,
                restoreExecutionMember: true,
              }).then((ok) => {
                if (ok) setRemovedNotice(null);
              });
            }}
          >
            撤销
          </button>
        </div>
      )}
      {readFailure !== '' ? (
        <div className="settings-dispatch-error" role="alert">
          <p className="settings-field-error">读不到成员配置：{readFailure}</p>
          <p className="settings-field-description">同时干几件和定时休息暂时改不了，没有默认值。</p>
        </div>
      ) : null}
      <div
        className={
          'settings-group-fields' +
          (checkedAtText === '' ? '' : ' settings-group-fields-has-health-time')
        }
      >
        {(['主力层', '辅助蜂群'] as const).map((tier) => (
          <div className="settings-member-tier" key={tier} data-tier={tier}>
            <h3 className="settings-member-tier-title">{TIER_TITLE[tier]}</h3>
            <div className="settings-member-list">
              {(tier === '辅助蜂群'
                ? [
                    ...REGISTRY_MEMBERS.filter(
                      (member) =>
                        member.tier === tier &&
                        members.some((candidate) => candidate.id === member.id),
                    ),
                    ...members
                      .filter(
                        (member) => !REGISTRY_MEMBERS.some((fixed) => fixed.name === member.name),
                      )
                      .map((member) => ({
                        id: member.id,
                        name: member.name,
                        seal: member.name.slice(0, 1),
                        role: '',
                        tier: '辅助蜂群' as const,
                        duty: '帮忙接拆细的小活',
                        color: 'var(--c-member-6)',
                      })),
                  ]
                : REGISTRY_MEMBERS.filter((member) => member.tier === tier)
              ).map((member) => {
                const row = healthRowOf(config?.health ?? null, member);
                const installed = installedState(row);
                const execution =
                  tier === '辅助蜂群'
                    ? members.find((candidate) => candidate.name === member.name)
                    : undefined;
                return (
                  <div className="settings-member-block" key={member.id} data-member={member.id}>
                    <MemberHead
                      member={{
                        ...member,
                        role: memberRoleText(member.id, member.role, mainSession),
                      }}
                      onDuty={config?.duty?.[member.id] ?? false}
                      installed={installed}
                      disabled={readFailure !== '' || config === null || saving}
                      dutyAvailable={installed !== false}
                      saveFailure={saveFailure?.name === member.name ? saveFailure.message : ''}
                      onDutyChange={(duty) =>
                        void apply({ name: member.name, id: member.id, duty })
                      }
                      onRemove={
                        execution === undefined
                          ? undefined
                          : () => requestRemove(member, execution.runningCount)
                      }
                    />
                    {removeTarget?.id === member.id ? (
                      <div className="settings-member-remove-confirm" role="alert">
                        <p>
                          会先停下{removeTarget.name}在跑的 {removeTarget.runningCount}{' '}
                          个对话，记录都留着
                        </p>
                        <div className="settings-member-remove-actions">
                          <button
                            type="button"
                            className="btn btn-danger"
                            disabled={saving || stopping}
                            onClick={() => {
                              setStopping(true);
                              void stopAndRemove().finally(() => setStopping(false));
                            }}
                          >
                            {stopping ? '正在停下…' : '停下并移出'}
                          </button>
                          <button
                            type="button"
                            className="btn"
                            autoFocus
                            onClick={() => setRemoveTarget(null)}
                          >
                            先不移
                          </button>
                        </div>
                      </div>
                    ) : null}
                    <p className="settings-member-description">
                      {memberDescription(member, row)}
                      {installed === false ? (
                        <>
                          {' '}
                          <button
                            type="button"
                            className="link-btn settings-member-install-link"
                            aria-expanded={installHelp === member.id}
                            onClick={() =>
                              setInstallHelp((current) => (current === member.id ? '' : member.id))
                            }
                          >
                            看怎么装
                          </button>
                        </>
                      ) : null}
                    </p>
                    {saveFailure?.name === member.name && saveFailure.message !== '' ? (
                      <p className="settings-field-error settings-member-save-error" role="alert">
                        没存上：{saveFailure.message}
                      </p>
                    ) : null}
                    {installed === false && installHelp === member.id ? (
                      <p className="settings-member-install-help" role="status">
                        {row?.fix ?? '装好这个成员后，重新打开风再体检。'}
                      </p>
                    ) : null}
                    {(member.id === 'claude' || member.id === 'codex') && needsLogin(row) ? (
                      <button
                        type="button"
                        className="btn settings-member-login-inline"
                        onClick={() => onOpenLogin(member.id as 'claude' | 'codex')}
                      >
                        去登录 {member.name}
                      </button>
                    ) : null}
                    {member.id === 'marvis' && installed !== false ? (
                      <button
                        type="button"
                        className="btn settings-member-login-inline"
                        disabled={openingMarvis}
                        onClick={() => {
                          setOpeningMarvis(true);
                          window.fengApp
                            .memberMarvisCommand('open')
                            .catch(() => undefined)
                            .finally(() => setOpeningMarvis(false));
                        }}
                      >
                        {openingMarvis ? '正在打开…' : '用风打开 Marvis'}
                      </button>
                    ) : null}
                    {execution === undefined ? null : (
                      <MemberGroup
                        member={execution}
                        disabled={readFailure !== ''}
                        onLimit={(limit) => void apply({ name: member.name, id: member.id, limit })}
                        onRest={(rest) => void apply({ name: member.name, id: member.id, rest })}
                        highlighted={
                          deepLinkId === 'dispatch.' + member.id + '.limit' ||
                          deepLinkId === 'dispatch.' + member.id + '.rest'
                        }
                      >
                        {member.id === 'feng' ? (
                          <>
                            <FengMcp highlighted={deepLinkId === 'dispatch.feng.mcp'} />
                            <FengRules highlighted={deepLinkId === 'dispatch.feng.rules'} />
                            <FengMagpie highlighted={deepLinkId === 'dispatch.feng.magpie'} />
                          </>
                        ) : null}
                      </MemberGroup>
                    )}
                  </div>
                );
              })}
              {tier === '辅助蜂群' ? (
                <div className="settings-member-add">
                  <button
                    type="button"
                    className="link-btn"
                    aria-expanded={addOpen}
                    onClick={() => setAddOpen((open) => !open)}
                  >
                    + 加一个执行成员
                  </button>
                  {addOpen ? (
                    <ExecutionMemberCandidates
                      report={config?.health ?? null}
                      existing={members.map((member) => member.id)}
                      onAdd={(id, label) => {
                        setAddOpen(false);
                        void apply({ name: label, addExecutionMember: { id, label } });
                      }}
                    />
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        ))}
      </div>
      <div className="settings-member-tier">
        <h3 className="settings-member-tier-title">网页帮手</h3>
        <div className="settings-member-list">
          <div className="settings-member-block">
            <GeminiWeb highlighted={deepLinkId === 'members.gemini'} />
          </div>
        </div>
      </div>
      <MemorySyncClients clients={memoryClients} sync={memorySync} error={memoryError} />
    </section>
  );
}

function ExecutionMemberCandidates({
  report,
  existing,
  onAdd,
}: {
  readonly report: MemberHealthReportView | null;
  readonly existing: readonly string[];
  readonly onAdd: (id: string, label: string) => void;
}) {
  const candidates = (report?.rows ?? []).filter(
    (row) =>
      row.id.toLowerCase() !== 'haiku' &&
      row.label.toLowerCase() !== 'haiku' &&
      !existing.includes(row.id) &&
      !REGISTRY_MEMBERS.some((member) => member.id === row.id) &&
      installedState(row) === true,
  );
  return (
    <div className="popover settings-member-candidates" role="dialog" aria-label="选择执行成员">
      {candidates.length === 0 ? (
        <p className="settings-member-candidate-empty">暂时没有装好、还没加进帮手的成员</p>
      ) : (
        candidates.map((row) => (
          <button
            type="button"
            className="settings-member-candidate"
            key={row.id}
            onClick={() => onAdd(row.id, row.label)}
          >
            {/* 加进辅助蜂群后用同一个颜色（见上面加成员时的 color），这里先照它上色，不然白字白底看不见 */}
            <span className="seal" style={{ background: 'var(--c-member-6)' }} aria-hidden="true">
              {row.label.slice(0, 1)}
            </span>
            <span>
              <strong>{row.label}</strong>
              <small>
                {memberDescription(
                  {
                    id: row.id,
                    name: row.label,
                    seal: row.label.slice(0, 1),
                    role: '',
                    tier: '辅助蜂群',
                    duty: '帮忙接拆细的小活',
                    color: 'var(--c-member-6)',
                  },
                  row,
                )}
              </small>
            </span>
          </button>
        ))
      )}
    </div>
  );
}

function MemberHead({
  member,
  onDuty,
  installed,
  disabled,
  dutyAvailable,
  saveFailure,
  onRemove,
  onDutyChange,
}: {
  readonly member: RegistryMember;
  readonly onDuty: boolean;
  readonly installed: boolean | null;
  readonly disabled: boolean;
  readonly dutyAvailable: boolean;
  readonly saveFailure: string;
  readonly onRemove: (() => void) | undefined;
  readonly onDutyChange: (duty: boolean) => void;
}) {
  return (
    <div className="settings-member-head">
      <div className="settings-member-identity">
        <span className="seal" style={{ background: member.color }} aria-hidden="true">
          {member.seal}
        </span>
        <h4 className="settings-member-name">
          {member.name}
          {member.role === '' ? null : (
            <span className="settings-member-role"> · {member.role}</span>
          )}
        </h4>
      </div>
      {dutyAvailable ? (
        <div className="settings-member-duty">
          {onRemove === undefined ? null : (
            <button type="button" className="link-btn settings-member-remove" onClick={onRemove}>
              移出帮手
            </button>
          )}
          <span className="settings-member-duty-label">在岗</span>
          <button
            type="button"
            role="switch"
            aria-label={member.name + '在岗'}
            aria-checked={onDuty}
            aria-invalid={saveFailure === '' ? undefined : true}
            className={'settings-switch' + (onDuty ? ' is-on' : '')}
            disabled={disabled || installed === false}
            onClick={() => onDutyChange(!onDuty)}
          >
            <span className="settings-switch-thumb" />
          </button>
        </div>
      ) : null}
    </div>
  );
}

function MemberGroup({
  member,
  disabled,
  onLimit,
  onRest,
  highlighted,
  children,
}: {
  readonly member: DispatchMemberView;
  readonly disabled: boolean;
  readonly onLimit: (limit: number) => void;
  readonly onRest: (rest: {
    enabled: boolean;
    first?: string;
    every?: number;
    duration?: number;
  }) => void;
  readonly highlighted: boolean;
  /** 这个成员独有的项（风的固定规矩），排在定时休息后面、同样缩进。 */
  readonly children?: ReactNode;
}) {
  const id = member.id;
  const [limitDraft, setLimitDraft] = useState(String(member.limit ?? ''));
  useEffect(() => setLimitDraft(String(member.limit ?? '')), [member.limit]);
  const [first, setFirst] = useState(member.restFirst || '09:00');
  const [every, setEvery] = useState(String(member.restEvery ?? 120));
  const [duration, setDuration] = useState(String(member.restDuration ?? 30));
  useEffect(() => {
    setFirst(member.restFirst || '09:00');
    setEvery(String(member.restEvery ?? 120));
    setDuration(String(member.restDuration ?? 30));
  }, [member.restFirst, member.restEvery, member.restDuration]);

  return (
    <div className="settings-member-execution">
      <div
        className={'settings-group-row settings-field' + (highlighted ? ' is-flash' : '')}
        data-settings-key={`dispatch.${id}.limit`}
      >
        <div className="settings-field-text">
          <label className="settings-field-label" htmlFor={`dispatch-limit-${id}`}>
            同时最多干几件
          </label>
          {member.note !== '' ? <p className="settings-field-description">{member.note}</p> : null}
        </div>
        <div className="settings-field-control">
          <input
            id={`dispatch-limit-${id}`}
            className="settings-control settings-control-number"
            type="number"
            min={1}
            max={8}
            step={1}
            value={limitDraft}
            disabled={disabled}
            onChange={(event) => setLimitDraft(event.target.value)}
            onBlur={() => {
              const value = Number(limitDraft);
              if (Number.isInteger(value) && value >= 1 && value <= 8 && value !== member.limit) {
                onLimit(value);
              } else setLimitDraft(String(member.limit ?? ''));
            }}
          />
          <span className="settings-member-running">正在干 {member.runningCount} 件</span>
        </div>
      </div>
      {member.limit !== null && member.runningCount > member.limit ? (
        <p className="settings-member-limit-warning">
          正在处理 {member.runningCount} 件事，超过新设定的 {member.limit} 件；手头做完后不再新接
        </p>
      ) : null}
      <div
        className={
          'settings-group-row settings-dispatch-rest-row' + (highlighted ? ' is-flash' : '')
        }
        data-settings-key={`dispatch.${id}.rest`}
      >
        <div className="settings-field">
          <div className="settings-field-text">
            <span className="settings-field-label" id={`dispatch-rest-${id}-label`}>
              定时休息
            </span>
            <p className="settings-field-description" id={`dispatch-rest-${id}-desc`}>
              每隔一段时间歇几分钟，歇的时候不接新任务
            </p>
          </div>
          <div className="settings-field-control">
            <button
              id={`dispatch-rest-${id}`}
              type="button"
              role="switch"
              aria-checked={member.restEnabled}
              aria-labelledby={`dispatch-rest-${id}-label`}
              aria-describedby={`dispatch-rest-${id}-desc`}
              className={'settings-switch' + (member.restEnabled ? ' is-on' : '')}
              disabled={disabled}
              onClick={() =>
                onRest({
                  enabled: !member.restEnabled,
                  ...(member.restEnabled
                    ? {}
                    : { first, every: Number(every), duration: Number(duration) }),
                })
              }
            >
              <span className="settings-switch-thumb" />
            </button>
          </div>
        </div>
        {member.restEnabled ? (
          <div className="settings-dispatch-rest">
            <label className="settings-dispatch-field">
              <span>从几点起</span>
              <input
                className="settings-control settings-control-clock"
                type="text"
                inputMode="numeric"
                placeholder="09:00"
                maxLength={5}
                value={first}
                onChange={(event) => setFirst(event.target.value)}
                onBlur={() => {
                  if (/^([01]\d|2[0-3]):[0-5]\d$/.test(first)) {
                    if (first !== member.restFirst) {
                      onRest({
                        enabled: true,
                        first,
                        every: Number(every),
                        duration: Number(duration),
                      });
                    }
                  } else {
                    setFirst(member.restFirst || '09:00');
                  }
                }}
              />
            </label>
            <label className="settings-dispatch-field">
              <span>每隔几分钟</span>
              <input
                className="settings-control settings-control-number"
                type="number"
                min={1}
                step={1}
                value={every}
                onChange={(event) => setEvery(event.target.value)}
                onBlur={() => {
                  const value = Number(every);
                  if (Number.isInteger(value) && value > 0 && value !== member.restEvery) {
                    onRest({ enabled: true, first, every: value, duration: Number(duration) });
                  }
                }}
              />
            </label>
            <label className="settings-dispatch-field">
              <span>歇几分钟</span>
              <input
                className="settings-control settings-control-number"
                type="number"
                min={1}
                step={1}
                value={duration}
                onChange={(event) => setDuration(event.target.value)}
                onBlur={() => {
                  const value = Number(duration);
                  if (Number.isInteger(value) && value > 0 && value !== member.restDuration) {
                    onRest({ enabled: true, first, every: Number(every), duration: value });
                  }
                }}
              />
            </label>
            {member.nextRest !== '' ? (
              <p className="settings-dispatch-next">下次休息 {member.nextRest}</p>
            ) : null}
          </div>
        ) : null}
      </div>
      {children}
    </div>
  );
}
