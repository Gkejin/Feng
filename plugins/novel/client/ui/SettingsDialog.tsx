/** 设置：从风的模型服务里挑模型、分工、每日预算、用量。密钥在风的设置里管，这里碰不到。 */
import { useCallback, useEffect, useState } from 'react';
import {
  ROLES,
  type DailyBudget,
  type Id,
  type Role,
  type RoleAssignment,
} from '../../src/core/types';
import type { ProfileView, ServiceView } from '../../src/core/types';
import { Button, ErrorLine, Field, Modal, Select, TextInput, useAction, useClient } from './kit';

const ROLE_LABEL: Record<Role, string> = {
  writer: '执笔（写正文）',
  planner: '策划（故事、大纲、拆场景）',
  extractor: '记录员（定稿回写）',
  checker: '审稿（找矛盾）',
  reviser: '改写（去 AI 味）',
};

interface Usage {
  today: {
    currency: string;
    cost: number;
    inputTokens: number;
    outputTokens: number;
    calls: number;
  }[];
  last30Days: {
    currency: string;
    cost: number;
    inputTokens: number;
    outputTokens: number;
    calls: number;
  }[];
  budget: DailyBudget | null;
}

export function SettingsDialog({ onClose }: { onClose: () => void }) {
  const client = useClient();
  const { run, error, busy } = useAction();
  const [profiles, setProfiles] = useState<ProfileView[]>([]);
  const [roles, setRoles] = useState<RoleAssignment>({});
  const [usage, setUsage] = useState<Usage | null>(null);
  /** null：还在读；读回来之前不说「还没有配模型服务」（走查第 49 条）。 */
  const [services, setServices] = useState<ServiceView[] | null>(null);
  const [editing, setEditing] = useState<ProfileView | 'new' | null>(null);
  const [budget, setBudget] = useState({ amount: '', currency: 'CNY' });
  const refresh = useCallback(
    () =>
      run(async () => {
        setServices(await client.call<ServiceView[]>('listModelServices'));
        setProfiles(await client.call<ProfileView[]>('listProfiles'));
        setRoles(await client.call<RoleAssignment>('getRoles'));
        const u = await client.call<Usage>('usageSummary');
        setUsage(u);
        setBudget({
          amount: u.budget ? String(u.budget.amount) : '',
          currency: u.budget?.currency ?? 'CNY',
        });
      }),
    [run, client],
  );
  useEffect(() => {
    void refresh();
  }, [refresh]);

  return (
    <Modal title="模型与用量" onClose={onClose} wide>
      <ErrorLine error={error} />
      <h3 className="mb-[var(--space-1)] text-[length:var(--text-base)] font-medium">用哪些模型</h3>
      <p className="mb-[var(--space-2)] text-[length:var(--text-label)] text-muted-foreground">
        接口地址和密钥在风的设置 → 模型服务里配（OpenAI 兼容和 Anthropic
        两种格式都行），这里只挑用哪项服务的哪个模型。写小说插件拿不到密钥。
      </p>
      {services !== null && services.length === 0 ? (
        <p className="mb-[var(--space-2)] text-[length:var(--text-label)] text-amber-600">
          风里还没有配模型服务。先到风的设置 → 模型服务里添加一项，再回来这里。
        </p>
      ) : null}
      {profiles.map((p) => (
        <div
          key={p.id}
          className="mb-[var(--space-1)] flex items-center gap-[var(--space-2)] text-[length:var(--text-base)]"
        >
          <span className="flex-1">
            {p.name}{' '}
            <span className="text-[length:var(--text-label)] text-muted-foreground">
              {p.serviceName ?? '（服务已删）'} · {p.model}
            </span>
            {p.problem ? (
              <span className="ml-[var(--space-1)] text-[length:var(--text-label)] text-amber-600">
                {p.problem}
              </span>
            ) : null}
            {!p.problem && p.viaHost ? (
              <span className="ml-[var(--space-1)] text-[length:var(--text-label)] text-muted-foreground">
                长场景分段写
              </span>
            ) : null}
          </span>
          <Button small onClick={() => setEditing(p)}>
            编辑
          </Button>
        </div>
      ))}
      <Button
        small
        kind="primary"
        disabled={services === null || services.length === 0}
        onClick={() => setEditing('new')}
      >
        添加模型
      </Button>

      {profiles.length > 0 ? (
        <>
          <h3 className="mt-[var(--space-4)] mb-[var(--space-1)] text-[length:var(--text-base)] font-medium">
            分工
          </h3>
          <p className="mb-[var(--space-2)] text-[length:var(--text-label)] text-muted-foreground">
            写正文用文笔好的模型；回写、审稿可以用便宜快的模型省钱。
          </p>
          {ROLES.map((r) => (
            <div
              key={r}
              className="mb-[var(--space-1)] grid grid-cols-2 items-center gap-[var(--space-2)] text-[length:var(--text-base)]"
            >
              <span>{ROLE_LABEL[r]}</span>
              <Select
                value={roles[r] ?? ''}
                options={[
                  { value: '', label: '（同执笔）' },
                  ...profiles.map((p) => ({ value: p.id, label: p.name })),
                ]}
                onChange={(v) =>
                  void run(async () =>
                    setRoles(
                      await client.call<RoleAssignment>('setRoles', {
                        roles: { ...roles, [r]: v || undefined },
                      }),
                    ),
                  )
                }
              />
            </div>
          ))}
        </>
      ) : null}

      <h3 className="mt-[var(--space-4)] mb-[var(--space-1)] text-[length:var(--text-base)] font-medium">
        每日预算
      </h3>
      <div className="flex items-end gap-[var(--space-2)]">
        <Field label="金额（留空不限）">
          <TextInput
            value={budget.amount}
            onChange={(amount) => setBudget({ ...budget, amount })}
          />
        </Field>
        <Field label="币种">
          <TextInput
            value={budget.currency}
            onChange={(currency) => setBudget({ ...budget, currency })}
          />
        </Field>
        <div className="mb-[var(--space-3)]">
          <Button
            small
            onClick={() =>
              void run(async () => {
                await client.call('setBudget', {
                  budget: budget.amount
                    ? { amount: Number(budget.amount), currency: budget.currency }
                    : null,
                });
                await refresh();
              })
            }
          >
            保存
          </Button>
        </div>
      </div>
      <p className="text-[length:var(--text-label)] text-muted-foreground">
        需要在接口里填价格才会算钱；超过预算后当天不再调用模型。
      </p>

      {usage ? (
        <div className="mt-[var(--space-3)] text-[length:var(--text-label)] text-muted-foreground">
          <UsageLine title="今天" rows={usage.today} />
          <UsageLine title="近 30 天" rows={usage.last30Days} />
        </div>
      ) : null}

      {editing ? (
        <ProfileEditor
          profile={editing === 'new' ? null : editing}
          services={services ?? []}
          busy={busy}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void refresh();
          }}
        />
      ) : null}
    </Modal>
  );
}

function UsageLine({ title, rows }: { title: string; rows: Usage['today'] }) {
  if (!rows.length) return <div>{title}：还没有调用。</div>;
  return (
    <div>
      {title}：
      {rows
        .map(
          (r) =>
            `${r.calls} 次，输入 ${r.inputTokens} / 输出 ${r.outputTokens} token${r.currency ? `，约 ${r.cost.toFixed(2)} ${r.currency}` : ''}`,
        )
        .join('；')}
    </div>
  );
}

function ProfileEditor({
  profile,
  services,
  onClose,
  onSaved,
}: {
  profile: ProfileView | null;
  services: ServiceView[];
  busy: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const client = useClient();
  const { run, error, busy } = useAction();
  const firstService = services.find((s) => s.enabled) ?? services[0];
  const [f, setF] = useState({
    name: profile?.name ?? '',
    serviceId: profile?.serviceId ?? firstService?.id ?? '',
    model: profile?.model ?? firstService?.models[0] ?? '',
    temperature: String(profile?.temperature ?? 0.8),
    maxTokens: String(profile?.maxTokens ?? 4096),
    segmentWords: String(profile?.segmentWords ?? 800),
    priceIn: profile?.pricing ? String(profile.pricing.input) : '',
    priceCached: profile?.pricing ? String(profile.pricing.cachedInput) : '',
    priceOut: profile?.pricing ? String(profile.pricing.output) : '',
    currency: profile?.pricing?.currency ?? 'CNY',
  });
  const [test, setTest] = useState<string | null>(null);
  const [savedId, setSavedId] = useState<Id | null>(profile?.id ?? null);
  const set = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  const service = services.find((s) => s.id === f.serviceId);
  const models = service?.models ?? [];
  const viaHost = !(service?.keyless && service.type === 'openai-compatible');

  const data = () => ({
    name: f.name.trim() || f.model.trim(),
    serviceId: f.serviceId,
    model: f.model.trim(),
    temperature: Number(f.temperature) || 0.8,
    maxTokens: Number(f.maxTokens) || 4096,
    segmentWords: Math.max(200, Math.min(3000, Number(f.segmentWords) || 800)),
    pricing:
      f.priceIn && f.priceOut
        ? {
            input: Number(f.priceIn),
            cachedInput: Number(f.priceCached || f.priceIn),
            output: Number(f.priceOut),
            currency: f.currency || 'CNY',
          }
        : null,
  });
  const save = () =>
    run(async () => {
      if (!f.serviceId || !f.model.trim())
        throw new Error('要选一项模型服务，再选或填一个模型名。');
      let id = savedId;
      if (id) await client.call('updateProfile', { id, patch: data() });
      else id = (await client.call<ProfileView>('createProfile', { data: data() })).id;
      setSavedId(id);
      return id;
    });

  return (
    <Modal title={profile ? `编辑：${profile.name}` : '添加模型'} onClose={onClose}>
      <ErrorLine error={error} />
      <Field label="名字" hint="随便起，方便你认，比如“DeepSeek 写正文”。">
        <TextInput value={f.name} onChange={set('name')} />
      </Field>
      <Field label="模型服务" hint="风的设置 → 模型服务里配好的那几项。">
        <Select
          value={f.serviceId}
          options={services.map((s) => ({
            value: s.id,
            label: `${s.name}${s.enabled ? '' : '（已关闭）'}${s.keyState === 'unconfigured' ? '（没存密钥）' : ''}`,
          }))}
          onChange={(serviceId) =>
            setF({
              ...f,
              serviceId,
              model: services.find((s) => s.id === serviceId)?.models[0] ?? f.model,
            })
          }
        />
      </Field>
      <Field
        label="模型名"
        hint={
          models.length
            ? '从这项服务勾选的模型里选；也可以直接改。'
            : '这项服务没勾选模型，照服务商文档填模型 ID。'
        }
      >
        {models.length ? (
          <Select
            value={models.includes(f.model) ? f.model : ''}
            options={[
              ...(models.includes(f.model) ? [] : [{ value: '', label: f.model || '（选一个）' }]),
              ...models.map((m) => ({ value: m, label: m })),
            ]}
            onChange={set('model')}
          />
        ) : null}
        <TextInput value={f.model} onChange={set('model')} />
      </Field>
      <div className="grid grid-cols-3 gap-[var(--space-2)]">
        <Field label="温度" hint="写正文 0.8 左右；太高会乱。">
          <TextInput value={f.temperature} onChange={set('temperature')} />
        </Field>
        <Field label="单次输出上限（token）">
          <TextInput value={f.maxTokens} onChange={set('maxTokens')} />
        </Field>
        <Field
          label="每段字数"
          hint={
            viaHost
              ? '风代发一次最多等 30 秒，长场景按这个字数分段接着写。'
              : '本机服务能边写边出字，不分段。'
          }
        >
          <TextInput value={f.segmentWords} onChange={set('segmentWords')} />
        </Field>
      </div>
      <div className="grid grid-cols-4 gap-[var(--space-2)]">
        <Field label="输入价/百万">
          <TextInput value={f.priceIn} onChange={set('priceIn')} />
        </Field>
        <Field label="缓存命中价">
          <TextInput value={f.priceCached} onChange={set('priceCached')} />
        </Field>
        <Field label="输出价/百万">
          <TextInput value={f.priceOut} onChange={set('priceOut')} />
        </Field>
        <Field label="币种">
          <TextInput value={f.currency} onChange={set('currency')} />
        </Field>
      </div>
      <div className="flex flex-wrap items-center gap-[var(--space-2)]">
        <Button
          kind="primary"
          disabled={busy}
          onClick={() => void save().then((id) => id && onSaved())}
        >
          保存
        </Button>
        <Button
          disabled={busy}
          onClick={() =>
            void run(async () => {
              const id = await save();
              if (!id) return;
              const r = await client.call<{ ok: boolean; latencyMs: number; message: string }>(
                'testProfile',
                { profileId: id },
              );
              setTest(r.ok ? `连通了，用时 ${r.latencyMs} 毫秒。${r.message}` : r.message);
            })
          }
        >
          {busy ? '测试中…' : '保存并测试'}
        </Button>
        {savedId ? (
          <Button
            small
            kind="danger"
            onClick={() => {
              if (window.confirm('删除这个模型配置？（风里的模型服务不受影响）'))
                void run(async () => {
                  await client.call('deleteProfile', { id: savedId });
                  onSaved();
                });
            }}
          >
            删除
          </Button>
        ) : null}
      </div>
      {test ? <p className="mt-[var(--space-2)] text-[length:var(--text-label)]">{test}</p> : null}
    </Modal>
  );
}
