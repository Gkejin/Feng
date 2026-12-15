/** 左栏：大纲树、设定集、伏笔。 */
import { useState } from 'react';
import type { Entity, EntityKind, Id, PlotThread } from '../../src/core/types';
import {
  Button,
  ErrorLine,
  Field,
  Modal,
  Select,
  Tabs,
  TextArea,
  TextInput,
  lines,
  useAction,
  useClient,
} from './kit';
import { scenesOf, type LoadedNovel } from './useNovel';

const KINDS: { value: EntityKind; label: string }[] = [
  { value: 'character', label: '人物' },
  { value: 'location', label: '地点' },
  { value: 'faction', label: '势力' },
  { value: 'item', label: '物品' },
  { value: 'concept', label: '概念' },
];

export function Sidebar(props: {
  data: LoadedNovel;
  sceneId: Id | null;
  onSelectScene: (id: Id) => void;
  reload: () => Promise<void>;
}) {
  const [tab, setTab] = useState<'outline' | 'bible' | 'threads'>('outline');
  return (
    <aside className="flex h-full w-72 shrink-0 flex-col border-r border-border">
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'outline', label: '大纲' },
          { value: 'bible', label: '设定集' },
          { value: 'threads', label: '伏笔' },
        ]}
      />
      <div className="flex-1 overflow-y-auto p-[var(--space-2)] text-[length:var(--text-base)]">
        {tab === 'outline' ? (
          <Outline {...props} />
        ) : tab === 'bible' ? (
          <Bible data={props.data} reload={props.reload} />
        ) : (
          <Threads data={props.data} reload={props.reload} />
        )}
      </div>
    </aside>
  );
}

function Outline({
  data,
  sceneId,
  onSelectScene,
  reload,
}: {
  data: LoadedNovel;
  sceneId: Id | null;
  onSelectScene: (id: Id) => void;
  reload: () => Promise<void>;
}) {
  const client = useClient();
  const { run, error, busy } = useAction();
  const [plan, setPlan] = useState<
    | null
    | { kind: 'chapters'; items: { title: string; goal: string; beats: string[] }[] }
    | { kind: 'scenes'; chapterId: Id; items: Record<string, unknown>[] }
  >(null);

  const addChapter = () =>
    run(async () => {
      await client.call('createChapter', {
        novelId: data.novel.id,
        data: { title: `第 ${data.chapters.length + 1} 章` },
      });
      await reload();
    });
  const addScene = (chapterId: Id) =>
    run(async () => {
      const s = await client.call<{ id: Id }>('createScene', {
        chapterId,
        data: { title: '新场景' },
      });
      await reload();
      onSelectScene(s.id);
    });
  const move = (id: Id, toIdx: number) =>
    run(async () => {
      await client.call('moveChapter', { id, toIdx });
      await reload();
    });
  const remove = (id: Id, title: string) => {
    if (!window.confirm(`删除“${title}”和它的所有场景？账本里指向这一章的记录会改指前一章。`))
      return;
    void run(async () => {
      await client.call('deleteChapter', { id });
      await reload();
    });
  };
  const suggestChapters = () =>
    run(async () =>
      setPlan({
        kind: 'chapters',
        items: await client.call('suggestChapters', { novelId: data.novel.id, count: 5 }),
      }),
    );
  const suggestScenes = (chapterId: Id) =>
    run(async () =>
      setPlan({
        kind: 'scenes',
        chapterId,
        items: await client.call('suggestScenes', { chapterId }),
      }),
    );
  const applyPlan = () =>
    run(async () => {
      if (!plan) return;
      if (plan.kind === 'chapters') {
        for (const c of plan.items)
          await client.call('createChapter', {
            novelId: data.novel.id,
            data: { title: c.title, goal: c.goal, beats: c.beats.join('\n') },
          });
      } else {
        for (const s of plan.items) {
          // 名字只给人看，存的是 id。
          const { povName, locationName, castNames, ...data } = s;
          void povName;
          void locationName;
          void castNames;
          await client.call('createScene', { chapterId: plan.chapterId, data });
        }
      }
      setPlan(null);
      await reload();
    });

  return (
    <div>
      <ErrorLine error={error} />
      {data.chapters.map((c) => (
        <div key={c.id} className="mb-[var(--space-2)]">
          <div className="group flex items-center gap-[var(--space-1)]">
            <span className="flex-1 truncate font-medium" title={c.goal}>
              {c.idx}. {c.title || '未命名'}
              <span className="ml-[var(--space-1)] text-[length:var(--text-label)] text-muted-foreground">
                {c.wordCount ? `${c.wordCount} 字` : ''}
              </span>
            </span>
            <span className="hidden gap-[var(--space-0-5)] group-hover:flex">
              <Button
                small
                onClick={() => void move(c.id, c.idx - 1)}
                disabled={c.idx === 1 || busy}
                title="上移"
              >
                ↑
              </Button>
              <Button
                small
                onClick={() => void move(c.id, c.idx + 1)}
                disabled={c.idx === data.chapters.length || busy}
                title="下移"
              >
                ↓
              </Button>
              <Button
                small
                onClick={() => void suggestScenes(c.id)}
                disabled={busy}
                title="按本章节拍拆分场景"
              >
                拆场景
              </Button>
              <Button small kind="danger" onClick={() => remove(c.id, c.title)} title="删除">
                ×
              </Button>
            </span>
          </div>
          <ul className="ml-[var(--space-3)] border-l border-border pl-[var(--space-2)]">
            {scenesOf(data, c.id).map((s) => (
              <li key={s.id}>
                <button
                  type="button"
                  onClick={() => onSelectScene(s.id)}
                  className={`w-full truncate rounded px-[calc(var(--space-1)*1.5)] py-[var(--space-1)] text-left ${s.id === sceneId ? 'bg-muted' : 'hover:bg-muted'}`}
                >
                  {s.title || `场景 ${s.idx}`}
                  <span className="ml-[var(--space-1)] text-[length:var(--text-label)] text-muted-foreground">
                    {s.status === 'card' ? '卡片' : `${s.words}/${s.targetWords}`}
                  </span>
                </button>
              </li>
            ))}
            <li>
              <Button small onClick={() => void addScene(c.id)} disabled={busy}>
                + 场景
              </Button>
            </li>
          </ul>
        </div>
      ))}
      <div className="flex gap-[var(--space-1)]">
        <Button small onClick={() => void addChapter()} disabled={busy}>
          + 章节
        </Button>
        <Button small onClick={() => void suggestChapters()} disabled={busy}>
          {busy ? '思考中…' : '让策划续写章纲'}
        </Button>
      </div>
      {plan ? (
        <Modal
          title={plan.kind === 'chapters' ? '章纲建议' : '场景拆分建议'}
          onClose={() => setPlan(null)}
        >
          <ol className="mb-[var(--space-3)] list-decimal space-y-[var(--space-2)] pl-[calc(var(--space-1)*5)] text-[length:var(--text-base)]">
            {plan.items.map((it, i) => (
              <li key={i}>
                <b>{String(it.title)}</b>：{String(it.goal)}
                {'outcome' in it ? (
                  <div className="text-[length:var(--text-label)] text-muted-foreground">
                    收在：{String(it['outcome'])}
                  </div>
                ) : null}
                {'beats' in it && Array.isArray(it.beats) ? (
                  <div className="text-[length:var(--text-label)] text-muted-foreground">
                    {it.beats.join(' → ')}
                  </div>
                ) : null}
              </li>
            ))}
          </ol>
          <p className="mb-[var(--space-2)] text-[length:var(--text-label)] text-muted-foreground">
            采用后会追加到大纲里，之后可以逐条修改。
          </p>
          <Button kind="primary" onClick={() => void applyPlan()} disabled={busy}>
            采用
          </Button>
        </Modal>
      ) : null}
    </div>
  );
}

function Bible({ data, reload }: { data: LoadedNovel; reload: () => Promise<void> }) {
  const client = useClient();
  const { run, error } = useAction();
  const [editing, setEditing] = useState<Entity | 'new' | null>(null);
  const [ruleText, setRuleText] = useState('');
  return (
    <div>
      <ErrorLine error={error} />
      {KINDS.map((k) => {
        const list = data.entities.filter((e) => e.kind === k.value);
        if (!list.length) return null;
        return (
          <div key={k.value} className="mb-[var(--space-3)]">
            <div className="mb-[var(--space-1)] text-[length:var(--text-label)] font-medium text-muted-foreground">
              {k.label}
            </div>
            {list.map((e) => (
              <button
                key={e.id}
                type="button"
                onClick={() => setEditing(e)}
                className="block w-full truncate rounded px-[calc(var(--space-1)*1.5)] py-[var(--space-1)] text-left hover:bg-muted"
              >
                {e.name}
                <span className="ml-[var(--space-1)] text-[length:var(--text-label)] text-muted-foreground">
                  {e.summary.slice(0, 16)}
                </span>
              </button>
            ))}
          </div>
        );
      })}
      <Button small onClick={() => setEditing('new')}>
        + 条目
      </Button>

      <div className="mt-[var(--space-4)] mb-[var(--space-1)] text-[length:var(--text-label)] font-medium text-muted-foreground">
        世界规则（硬规则每次都带上）
      </div>
      {data.rules.map((r) => (
        <div
          key={r.id}
          className="group flex items-start gap-[var(--space-1)] py-[var(--space-0-5)]"
        >
          <button
            type="button"
            title="切换硬/软规则"
            className={`shrink-0 rounded px-[var(--space-1)] text-[length:var(--text-label)] ${r.hard ? 'bg-primary text-primary-foreground' : 'border border-border'}`}
            onClick={() =>
              void run(async () => {
                await client.call('updateRule', { id: r.id, patch: { hard: !r.hard } });
                await reload();
              })
            }
          >
            {r.hard ? '硬' : '软'}
          </button>
          <span className="flex-1">{r.text}</span>
          <span className="hidden group-hover:inline">
            <Button
              small
              kind="danger"
              onClick={() =>
                void run(async () => {
                  await client.call('deleteRule', { id: r.id });
                  await reload();
                })
              }
            >
              ×
            </Button>
          </span>
        </div>
      ))}
      <div className="mt-[var(--space-1)] flex gap-[var(--space-1)]">
        <TextInput value={ruleText} onChange={setRuleText} placeholder="例如：魔法需要付出寿命" />
        <Button
          small
          onClick={() =>
            void run(async () => {
              if (!ruleText.trim()) return;
              await client.call('createRule', {
                novelId: data.novel.id,
                data: { text: ruleText.trim() },
              });
              setRuleText('');
              await reload();
            })
          }
        >
          加
        </Button>
      </div>
      {editing ? (
        <EntityEditor
          data={data}
          entity={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          reload={reload}
        />
      ) : null}
    </div>
  );
}

function EntityEditor({
  data,
  entity,
  onClose,
  reload,
}: {
  data: LoadedNovel;
  entity: Entity | null;
  onClose: () => void;
  reload: () => Promise<void>;
}) {
  const client = useClient();
  const { run, error, busy } = useAction();
  const [form, setForm] = useState({
    kind: entity?.kind ?? 'character',
    name: entity?.name ?? '',
    aliases: entity?.aliases.join('\n') ?? '',
    summary: entity?.summary ?? '',
    voice: entity?.voice ?? '',
    detail: entity?.detail ?? '',
    importance: entity?.importance ?? 'minor',
  });
  const [fact, setFact] = useState({ attribute: '', value: '', secret: false, afterChapterId: '' });
  const facts = entity ? data.facts.filter((f) => f.entityId === entity.id) : [];
  const chapterTitle = (id: Id | null) =>
    id ? `第 ${data.chapters.find((c) => c.id === id)?.idx ?? '?'} 章` : '';
  const save = () =>
    run(async () => {
      const payload = { ...form, aliases: lines(form.aliases), name: form.name.trim() };
      if (!payload.name) throw new Error('名字不能为空');
      if (entity) await client.call('updateEntity', { id: entity.id, patch: payload });
      else await client.call('createEntity', { novelId: data.novel.id, data: payload });
      await reload();
      onClose();
    });
  return (
    <Modal title={entity ? `编辑：${entity.name}` : '新条目'} onClose={onClose}>
      <ErrorLine error={error} />
      <div className="grid grid-cols-2 gap-[var(--space-2)]">
        <Field label="类型">
          <Select
            value={form.kind}
            options={KINDS}
            onChange={(kind) => setForm({ ...form, kind })}
          />
        </Field>
        <Field label="重要程度">
          <Select
            value={form.importance}
            options={[
              { value: 'core', label: '核心' },
              { value: 'major', label: '主要' },
              { value: 'minor', label: '次要' },
            ]}
            onChange={(importance) => setForm({ ...form, importance })}
          />
        </Field>
      </div>
      <Field label="名字">
        <TextInput value={form.name} onChange={(name) => setForm({ ...form, name })} />
      </Field>
      <Field label="别名" hint="每行一个。检查和抽取时会一起识别。">
        <TextArea
          rows={2}
          value={form.aliases}
          onChange={(aliases) => setForm({ ...form, aliases })}
        />
      </Field>
      <Field label="简介" hint="会放进写作上下文，100 字以内最好。">
        <TextArea value={form.summary} onChange={(summary) => setForm({ ...form, summary })} />
      </Field>
      {form.kind === 'character' ? (
        <Field
          label="说话方式"
          hint="口头禅、句子长短、两三句样例台词。这是防止人物说话都一个腔调的关键。"
        >
          <TextArea rows={3} value={form.voice} onChange={(voice) => setForm({ ...form, voice })} />
        </Field>
      ) : null}
      <Field label="详细设定" hint="只给你看，不进上下文。">
        <TextArea
          rows={4}
          value={form.detail}
          onChange={(detail) => setForm({ ...form, detail })}
        />
      </Field>
      <Button kind="primary" onClick={() => void save()} disabled={busy}>
        保存
      </Button>
      {entity ? (
        <Button
          kind="danger"
          onClick={() => {
            if (window.confirm(`删除“${entity.name}”？它的状态记录也会删除。`))
              void run(async () => {
                await client.call('deleteEntity', { id: entity.id });
                await reload();
                onClose();
              });
          }}
        >
          删除
        </Button>
      ) : null}

      {entity ? (
        <div className="mt-[var(--space-4)] border-t border-border pt-[var(--space-3)]">
          <div className="mb-[var(--space-2)] text-[length:var(--text-base)] font-medium">
            状态账本
          </div>
          <table className="mb-[var(--space-2)] w-full text-[length:var(--text-label)]">
            <tbody>
              {facts.map((f) => (
                <tr key={f.id} className="border-b border-border">
                  <td className="py-[var(--space-1)] pr-[var(--space-2)] text-muted-foreground">
                    {f.attribute}
                  </td>
                  <td className="py-[var(--space-1)] pr-[var(--space-2)]">
                    {f.secret ? '🔒 ' : ''}
                    {f.value}
                  </td>
                  <td className="py-[var(--space-1)] pr-[var(--space-2)] text-muted-foreground">
                    {f.afterChapterId ? `${chapterTitle(f.afterChapterId)}之后` : '开书起'}
                    {f.untilChapterId ? ` → ${chapterTitle(f.untilChapterId)}后失效` : ''}
                  </td>
                  <td>
                    <Button
                      small
                      kind="danger"
                      onClick={() =>
                        void run(async () => {
                          await client.call('deleteFact', { id: f.id });
                          await reload();
                        })
                      }
                    >
                      ×
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="grid grid-cols-[1fr_2fr_auto] gap-[var(--space-1)]">
            <TextInput
              value={fact.attribute}
              onChange={(attribute) => setFact({ ...fact, attribute })}
              placeholder="属性，如 状态/位置/伤势"
            />
            <TextInput
              value={fact.value}
              onChange={(value) => setFact({ ...fact, value })}
              placeholder="值"
            />
            <Button
              small
              onClick={() =>
                void run(async () => {
                  if (!fact.attribute.trim() || !fact.value.trim()) return;
                  await client.call('createFact', {
                    novelId: data.novel.id,
                    data: {
                      entityId: entity.id,
                      attribute: fact.attribute,
                      value: fact.value,
                      secret: fact.secret,
                      afterChapterId: fact.afterChapterId || null,
                    },
                  });
                  setFact({ attribute: '', value: '', secret: false, afterChapterId: '' });
                  await reload();
                })
              }
            >
              记一条
            </Button>
          </div>
          <div className="mt-[var(--space-1)] flex items-center gap-[var(--space-3)] text-[length:var(--text-label)]">
            <label>
              <input
                type="checkbox"
                checked={fact.secret}
                onChange={(e) => setFact({ ...fact, secret: e.target.checked })}
              />{' '}
              读者暂不知道
            </label>
            <select
              className="rounded border border-border bg-transparent px-[var(--space-1)]"
              value={fact.afterChapterId}
              onChange={(e) => setFact({ ...fact, afterChapterId: e.target.value })}
            >
              <option value="">开书起成立</option>
              {data.chapters.map((c) => (
                <option key={c.id} value={c.id}>
                  第 {c.idx} 章之后成立
                </option>
              ))}
            </select>
          </div>
        </div>
      ) : null}
    </Modal>
  );
}

const THREAD_KINDS = [
  { value: 'foreshadow', label: '伏笔' },
  { value: 'mystery', label: '悬念' },
  { value: 'promise', label: '承诺' },
  { value: 'subplot', label: '支线' },
] as const;

function Threads({ data, reload }: { data: LoadedNovel; reload: () => Promise<void> }) {
  const client = useClient();
  const { run, error } = useAction();
  const [form, setForm] = useState({
    title: '',
    description: '',
    kind: 'foreshadow' as PlotThread['kind'],
    plantChapterId: '',
    payoffChapterId: '',
  });
  const idx = (id: Id | null) => (id ? data.chapters.find((c) => c.id === id)?.idx : undefined);
  const current = data.chapters.filter((c) => c.status !== 'planned').length;
  const statusLabel: Record<PlotThread['status'], string> = {
    planned: '计划中',
    open: '已埋下',
    resolved: '已回收',
    dropped: '已放弃',
  };
  return (
    <div>
      <ErrorLine error={error} />
      {data.threads.map((t) => {
        const pay = idx(t.payoffChapterId);
        const overdue = t.status === 'open' && pay !== undefined && pay < current;
        return (
          <div
            key={t.id}
            className="mb-[var(--space-2)] rounded border border-border p-[var(--space-2)]"
          >
            <div className="flex items-center gap-[var(--space-1)]">
              <span className="flex-1 font-medium">{t.title}</span>
              <span
                className={`text-[length:var(--text-label)] ${overdue ? 'text-amber-600' : 'text-muted-foreground'}`}
              >
                {overdue ? '该回收了' : statusLabel[t.status]}
              </span>
            </div>
            <div className="text-[length:var(--text-label)] text-muted-foreground">
              {t.description}
            </div>
            <div className="text-[length:var(--text-label)] text-muted-foreground">
              {idx(t.plantChapterId) ? `第 ${idx(t.plantChapterId)} 章埋` : ''}{' '}
              {pay ? `· 第 ${pay} 章收` : ''}
            </div>
            <div className="mt-[var(--space-1)] flex gap-[var(--space-1)]">
              {t.status !== 'resolved' ? (
                <Button
                  small
                  onClick={() =>
                    void run(async () => {
                      await client.call('updateThread', {
                        id: t.id,
                        patch: { status: 'resolved' },
                      });
                      await reload();
                    })
                  }
                >
                  标为已回收
                </Button>
              ) : null}
              <Button
                small
                kind="danger"
                onClick={() =>
                  void run(async () => {
                    await client.call('deleteThread', { id: t.id });
                    await reload();
                  })
                }
              >
                删除
              </Button>
            </div>
          </div>
        );
      })}
      <div className="mt-[var(--space-3)] rounded border border-dashed border-border p-[var(--space-2)]">
        <TextInput
          value={form.title}
          onChange={(title) => setForm({ ...form, title })}
          placeholder="伏笔名，如：半张船票"
        />
        <div className="h-1" />
        <TextArea
          rows={2}
          value={form.description}
          onChange={(description) => setForm({ ...form, description })}
          placeholder="埋的是什么，打算怎么收"
        />
        <div className="mt-[var(--space-1)] grid grid-cols-3 gap-[var(--space-1)] text-[length:var(--text-label)]">
          <select
            className="rounded border bg-transparent"
            value={form.kind}
            onChange={(e) => setForm({ ...form, kind: e.target.value as PlotThread['kind'] })}
          >
            {THREAD_KINDS.map((k) => (
              <option key={k.value} value={k.value}>
                {k.label}
              </option>
            ))}
          </select>
          <select
            className="rounded border bg-transparent"
            value={form.plantChapterId}
            onChange={(e) => setForm({ ...form, plantChapterId: e.target.value })}
          >
            <option value="">埋在…</option>
            {data.chapters.map((c) => (
              <option key={c.id} value={c.id}>
                第 {c.idx} 章
              </option>
            ))}
          </select>
          <select
            className="rounded border bg-transparent"
            value={form.payoffChapterId}
            onChange={(e) => setForm({ ...form, payoffChapterId: e.target.value })}
          >
            <option value="">收在…</option>
            {data.chapters.map((c) => (
              <option key={c.id} value={c.id}>
                第 {c.idx} 章
              </option>
            ))}
          </select>
        </div>
        <div className="mt-[var(--space-1)]">
          <Button
            small
            onClick={() =>
              void run(async () => {
                if (!form.title.trim()) return;
                await client.call('createThread', {
                  novelId: data.novel.id,
                  data: {
                    ...form,
                    plantChapterId: form.plantChapterId || null,
                    payoffChapterId: form.payoffChapterId || null,
                  },
                });
                setForm({
                  title: '',
                  description: '',
                  kind: 'foreshadow',
                  plantChapterId: '',
                  payoffChapterId: '',
                });
                await reload();
              })
            }
          >
            + 伏笔
          </Button>
        </div>
      </div>
    </div>
  );
}
