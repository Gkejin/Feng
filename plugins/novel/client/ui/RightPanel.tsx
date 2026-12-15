/** 右栏：场景卡、上下文预览、检查、待确认变更、版本。 */
import { useCallback, useEffect, useState } from 'react';
import type {
  ContextOverrides,
  ContextReport,
  Id,
  Issue,
  Proposal,
  Scene,
  SceneVersion,
} from '../../src/core/types';
import type { Replacement } from '../../src/core/types';
import {
  Button,
  ErrorLine,
  Field,
  Select,
  Tabs,
  TextArea,
  TextInput,
  lines,
  useAction,
  useClient,
} from './kit';
import type { EditorHandle } from './SceneEditor';
import type { LoadedNovel } from './useNovel';

export type RightTab = 'card' | 'context' | 'checks' | 'proposals' | 'versions';

export function RightPanel(props: {
  data: LoadedNovel;
  sceneId: Id | null;
  tab: RightTab;
  onTab: (t: RightTab) => void;
  overrides: ContextOverrides;
  onOverrides: (o: ContextOverrides) => void;
  issues: Issue[];
  onIssues: (i: Issue[]) => void;
  editor: EditorHandle | null;
  reload: () => Promise<void>;
  onSceneTextChanged: () => void;
}) {
  return (
    <aside className="flex h-full w-96 shrink-0 flex-col border-l border-border">
      <Tabs
        value={props.tab}
        onChange={props.onTab}
        tabs={[
          { value: 'card', label: '场景卡' },
          { value: 'context', label: '上下文' },
          { value: 'checks', label: `检查${props.issues.length ? ` ${props.issues.length}` : ''}` },
          { value: 'proposals', label: '定稿' },
          { value: 'versions', label: '版本' },
        ]}
      />
      <div className="flex-1 overflow-y-auto p-[var(--space-3)] text-[length:var(--text-base)]">
        {!props.sceneId && props.tab !== 'proposals' ? (
          <p className="text-muted-foreground">在左边选一个场景。</p>
        ) : props.tab === 'card' ? (
          <SceneCard
            key={props.sceneId}
            data={props.data}
            sceneId={props.sceneId!}
            reload={props.reload}
          />
        ) : props.tab === 'context' ? (
          <ContextPreview
            sceneId={props.sceneId!}
            overrides={props.overrides}
            onOverrides={props.onOverrides}
          />
        ) : props.tab === 'checks' ? (
          <Checks
            sceneId={props.sceneId!}
            issues={props.issues}
            onIssues={props.onIssues}
            editor={props.editor}
            onSceneTextChanged={props.onSceneTextChanged}
          />
        ) : props.tab === 'proposals' ? (
          <Proposals data={props.data} sceneId={props.sceneId} reload={props.reload} />
        ) : (
          <Versions sceneId={props.sceneId!} onRestored={props.onSceneTextChanged} />
        )}
      </div>
    </aside>
  );
}

function SceneCard({
  data,
  sceneId,
  reload,
}: {
  data: LoadedNovel;
  sceneId: Id;
  reload: () => Promise<void>;
}) {
  const client = useClient();
  const { run, error, busy } = useAction();
  const [s, setS] = useState<Scene | null>(null);
  useEffect(() => {
    void client.call<Scene>('getScene', { id: sceneId }).then(setS);
  }, [client, sceneId]);
  if (!s) return null;
  const people = data.entities.filter((e) => e.kind === 'character');
  const places = data.entities.filter((e) => e.kind === 'location');
  const save = (patch: Partial<Scene>) =>
    run(async () => {
      const next = await client.call<Scene>('updateScene', { id: sceneId, patch });
      setS(next);
      await reload();
    });
  const none = { value: '', label: '（未设）' };
  return (
    <div>
      <ErrorLine error={error} />
      <p className="mb-[var(--space-3)] text-[length:var(--text-label)] text-muted-foreground">
        场景卡是这一场的“合同”：模型只按这里写。目标、阻碍、结果越具体，写出来越不跑偏。
      </p>
      <div className="grid grid-cols-2 gap-[var(--space-2)]">
        <Field label="视角人物">
          <Select
            value={s.povId ?? ''}
            options={[none, ...people.map((p) => ({ value: p.id, label: p.name }))]}
            onChange={(v) => void save({ povId: v || null })}
          />
        </Field>
        <Field label="地点">
          <Select
            value={s.locationId ?? ''}
            options={[none, ...places.map((p) => ({ value: p.id, label: p.name }))]}
            onChange={(v) => void save({ locationId: v || null })}
          />
        </Field>
      </div>
      <Field label="时间">
        <TextInput
          value={s.timeNote}
          onChange={(timeNote) => setS({ ...s, timeNote })}
          onBlur={() => void save({ timeNote: s.timeNote })}
        />
      </Field>
      <Field label="目标" hint="视角人物这一场想要什么。">
        <TextArea
          rows={2}
          value={s.goal}
          onChange={(goal) => setS({ ...s, goal })}
          onBlur={() => void save({ goal: s.goal })}
        />
      </Field>
      <Field label="阻碍" hint="谁或什么挡着他。没有阻碍的场景通常是废场。">
        <TextArea
          rows={2}
          value={s.conflict}
          onChange={(conflict) => setS({ ...s, conflict })}
          onBlur={() => void save({ conflict: s.conflict })}
        />
      </Field>
      <Field label="结果" hint="写到哪里收住。模型最容易在这里自作主张，务必写清。">
        <TextArea
          rows={2}
          value={s.outcome}
          onChange={(outcome) => setS({ ...s, outcome })}
          onBlur={() => void save({ outcome: s.outcome })}
        />
      </Field>
      <Field label="必须出现" hint="每行一条。">
        <TextArea
          rows={2}
          value={s.mustInclude.join('\n')}
          onChange={(v) => setS({ ...s, mustInclude: v.split('\n') })}
          onBlur={() => void save({ mustInclude: lines(s.mustInclude.join('\n')) })}
        />
      </Field>
      <Field label="此时不能揭示" hint="每行一条。会写进提示词，也会在检查时比对。">
        <TextArea
          rows={2}
          value={s.mustAvoid.join('\n')}
          onChange={(v) => setS({ ...s, mustAvoid: v.split('\n') })}
          onBlur={() => void save({ mustAvoid: lines(s.mustAvoid.join('\n')) })}
        />
      </Field>
      <Field label="出场人物">
        <div className="flex flex-wrap gap-[var(--space-1)]">
          {people.map((p) => {
            const on = s.castIds.includes(p.id) || s.povId === p.id;
            return (
              <button
                key={p.id}
                type="button"
                disabled={s.povId === p.id || busy}
                onClick={() =>
                  void save({
                    castIds: on ? s.castIds.filter((x) => x !== p.id) : [...s.castIds, p.id],
                  })
                }
                className={`rounded-full border px-[var(--space-2)] py-[var(--space-0-5)] text-[length:var(--text-label)] ${on ? 'border-primary bg-primary text-primary-foreground' : 'border-border'}`}
              >
                {p.name}
              </button>
            );
          })}
        </div>
      </Field>
      <Field label="相关伏笔">
        <div className="flex flex-wrap gap-[var(--space-1)]">
          {data.threads
            .filter((t) => t.status !== 'resolved' && t.status !== 'dropped')
            .map((t) => {
              const on = s.threadIds.includes(t.id);
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() =>
                    void save({
                      threadIds: on
                        ? s.threadIds.filter((x) => x !== t.id)
                        : [...s.threadIds, t.id],
                    })
                  }
                  className={`rounded-full border px-[var(--space-2)] py-[var(--space-0-5)] text-[length:var(--text-label)] ${on ? 'border-amber-600 text-amber-700' : 'border-border'}`}
                >
                  {t.title}
                </button>
              );
            })}
        </div>
      </Field>
      <Field label="目标字数">
        <TextInput
          type="number"
          value={String(s.targetWords)}
          onChange={(v) => setS({ ...s, targetWords: Number(v) || 0 })}
          onBlur={() => void save({ targetWords: s.targetWords })}
        />
      </Field>
      <div className="flex gap-[var(--space-2)]">
        <Button
          small
          onClick={() => void save({ status: s.status === 'final' ? 'draft' : 'final' })}
        >
          {s.status === 'final' ? '改回草稿' : '标为定稿'}
        </Button>
        <Button
          small
          kind="danger"
          onClick={() => {
            if (window.confirm('删除这一场？'))
              void run(async () => {
                await client.call('deleteScene', { id: sceneId });
                await reload();
              });
          }}
        >
          删除场景
        </Button>
      </div>
    </div>
  );
}

function ContextPreview({
  sceneId,
  overrides,
  onOverrides,
}: {
  sceneId: Id;
  overrides: ContextOverrides;
  onOverrides: (o: ContextOverrides) => void;
}) {
  const client = useClient();
  const { run, error } = useAction();
  const [r, setR] = useState<{
    report: ContextReport;
    messages: { role: string; content: string }[];
  } | null>(null);
  const [show, setShow] = useState(false);
  useEffect(() => {
    void run(async () => setR(await client.call('previewContext', { sceneId, overrides })));
  }, [run, client, sceneId, overrides]);
  if (!r) return <ErrorLine error={error} />;
  const { report } = r;
  const toggle = (list: 'pinned' | 'excluded', key: string) => {
    const other = list === 'pinned' ? 'excluded' : 'pinned';
    const has = overrides[list].includes(key);
    onOverrides({
      ...overrides,
      [list]: has ? overrides[list].filter((k) => k !== key) : [...overrides[list], key],
      [other]: overrides[other].filter((k) => k !== key),
    });
  };
  const pct = Math.min(100, Math.round((report.totalTokens / report.budget) * 100));
  return (
    <div>
      <ErrorLine error={error} />
      <p className="mb-[var(--space-1)] text-[length:var(--text-label)] text-muted-foreground">
        这一场发给模型的资料，约 {report.totalTokens} / {report.budget} token。
      </p>
      <div className="mb-[var(--space-3)] h-1.5 rounded bg-muted">
        <div
          className={`h-1.5 rounded ${pct > 95 ? 'bg-amber-500' : 'bg-primary'}`}
          style={{ width: `${pct}%` }}
        />
      </div>
      {report.warnings.map((w, i) => (
        <p
          key={i}
          className="mb-[var(--space-2)] rounded bg-amber-50 px-[var(--space-2)] py-[var(--space-1)] text-[length:var(--text-label)] text-amber-800 dark:bg-amber-950 dark:text-amber-200"
        >
          {w}
        </p>
      ))}
      <table className="w-full text-[length:var(--text-label)]">
        <tbody>
          {report.items.map((it) => (
            <tr
              key={it.key}
              className={`border-b border-border ${it.dropped ? 'text-muted-foreground line-through' : ''}`}
            >
              <td className="py-[var(--space-1)] pr-[var(--space-1)]">
                {it.label}
                {it.shrunk ? '（已缩短）' : ''}
                {it.required ? '' : ''}
              </td>
              <td className="py-[var(--space-1)] pr-[var(--space-1)] text-right tabular-nums">
                {it.tokens}
              </td>
              <td className="py-[var(--space-1)] text-right whitespace-nowrap">
                {it.required ? (
                  <span className="text-muted-foreground">必带</span>
                ) : (
                  <>
                    <button
                      type="button"
                      title="一定带上"
                      className={`px-[var(--space-1)] ${overrides.pinned.includes(it.key) ? 'text-foreground' : 'text-muted-foreground/50'}`}
                      onClick={() => toggle('pinned', it.key)}
                    >
                      钉
                    </button>
                    <button
                      type="button"
                      title="这次不带"
                      className={`px-[var(--space-1)] ${overrides.excluded.includes(it.key) ? 'text-destructive' : 'text-muted-foreground/50'}`}
                      onClick={() => toggle('excluded', it.key)}
                    >
                      去
                    </button>
                  </>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-[var(--space-3)]">
        <Button small onClick={() => setShow(!show)}>
          {show ? '收起原文' : '查看完整提示词'}
        </Button>
        {show
          ? r.messages.map((m, i) => (
              <pre
                key={i}
                className="mt-[var(--space-2)] max-h-96 overflow-auto whitespace-pre-wrap rounded bg-muted p-[var(--space-2)] text-[length:var(--text-label)]"
              >
                <b>{m.role}</b>
                {'\n'}
                {m.content}
              </pre>
            ))
          : null}
      </div>
    </div>
  );
}

const CATEGORY_LABEL: Record<string, string> = {
  cliche: '套话',
  template: '模板句',
  density: '高频词',
  emotion_telling: '直说情绪',
  ending: '升华结尾',
  monotone: '句式单调',
  repetition: '复读',
  copy: '照抄样本',
  dead_character: '人物状态',
  off_cast: '名单外人物',
  unknown_term: '新名词',
  word_count: '字数',
  missing_info: '漏写',
  reveal: '提前揭示',
  contradiction: '矛盾',
  rule: '违反规则',
  timeline: '时间线',
  character: '人物失真',
  pov: '视角越界',
  pacing: '节奏',
  other: '其它',
};

function Checks({
  sceneId,
  issues,
  onIssues,
  editor,
  onSceneTextChanged,
}: {
  sceneId: Id;
  issues: Issue[];
  onIssues: (i: Issue[]) => void;
  editor: EditorHandle | null;
  onSceneTextChanged: () => void;
}) {
  const client = useClient();
  const { run, error, busy } = useAction();
  const [reps, setReps] = useState<Replacement[] | null>(null);
  const local = () =>
    run(async () => onIssues(await client.call<Issue[]>('runLocalChecks', { sceneId })));
  const model = () =>
    run(async () => {
      const m = await client.call<Issue[]>('runModelReview', { sceneId });
      onIssues([...issues.filter((i) => i.source === 'local'), ...m]);
    });
  const revise = () =>
    run(async () =>
      setReps(
        await client.call<Replacement[]>('reviseFlagged', {
          sceneId,
          issues: issues.filter((i) => i.located),
        }),
      ),
    );
  const apply = (list: Replacement[]) =>
    run(async () => {
      const r = await client.call<{ applied: number; skipped: number }>('applyReplacements', {
        sceneId,
        replacements: list,
      });
      setReps(null);
      onSceneTextChanged();
      onIssues(await client.call<Issue[]>('runLocalChecks', { sceneId }));
      if (r.skipped) window.alert(`${r.skipped} 处原文已经改动过，没有替换。`);
    });
  const sev = {
    error: 'text-destructive',
    warn: 'text-amber-600',
    info: 'text-muted-foreground',
  } as const;
  return (
    <div>
      <ErrorLine error={error} />
      <div className="mb-[var(--space-3)] flex flex-wrap gap-[var(--space-1)]">
        <Button small onClick={() => void local()} disabled={busy}>
          本地检查
        </Button>
        <Button
          small
          onClick={() => void model()}
          disabled={busy}
          title="调用审稿模型找设定矛盾、视角越界等硬伤（花钱）"
        >
          {busy ? '审稿中…' : '模型审稿'}
        </Button>
        <Button
          small
          kind="primary"
          onClick={() => void revise()}
          disabled={busy || !issues.some((i) => i.located)}
          title="把标出的句子交给改写模型，先看建议再决定"
        >
          批量改写标出的句子
        </Button>
      </div>
      {issues.length === 0 ? (
        <p className="text-[length:var(--text-label)] text-muted-foreground">
          没有发现问题。生成完会自动跑一次本地检查。
        </p>
      ) : null}
      {issues.map((it) => (
        <div key={it.id} className="mb-[var(--space-2)] border-b border-border pb-[var(--space-2)]">
          <div className="flex items-center gap-[var(--space-1)] text-[length:var(--text-label)]">
            <span className={sev[it.severity]}>●</span>
            <span className="font-medium">{CATEGORY_LABEL[it.category] ?? it.category}</span>
            <span className="text-muted-foreground">{it.source === 'model' ? '审稿' : '本地'}</span>
            {it.located && it.start !== undefined ? (
              <Button small onClick={() => editor?.select(it.start!, it.end!)}>
                定位
              </Button>
            ) : it.quote ? (
              <span className="text-muted-foreground">（原文里没找到这句）</span>
            ) : null}
          </div>
          {it.quote ? (
            <div className="mt-[var(--space-0-5)] text-[length:var(--text-label)] text-muted-foreground">
              “{it.quote}”
            </div>
          ) : null}
          <div className="text-[length:var(--text-label)]">{it.message}</div>
          {it.suggestion ? (
            <div className="text-[length:var(--text-label)] text-muted-foreground">
              建议：{it.suggestion}
            </div>
          ) : null}
        </div>
      ))}
      {reps ? (
        <div className="mt-[var(--space-3)] rounded border border-border p-[var(--space-2)]">
          <div className="mb-[var(--space-2)] text-[length:var(--text-label)] font-medium">
            改写建议（{reps.length} 处）
          </div>
          {reps.map((r, i) => (
            <div key={i} className="mb-[var(--space-2)] text-[length:var(--text-label)]">
              <div className="text-muted-foreground line-through">{r.original}</div>
              <div>{r.replacement}</div>
            </div>
          ))}
          <Button
            small
            kind="primary"
            onClick={() => void apply(reps)}
            disabled={busy || !reps.length}
          >
            全部替换
          </Button>
          <Button small onClick={() => setReps(null)}>
            不用了
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function Proposals({
  data,
  sceneId,
  reload,
}: {
  data: LoadedNovel;
  sceneId: Id | null;
  reload: () => Promise<void>;
}) {
  const client = useClient();
  const { run, error, busy } = useAction();
  const chapterId = sceneId ? (data.scenes.find((s) => s.id === sceneId)?.chapterId ?? null) : null;
  const [list, setList] = useState<Proposal[]>([]);
  const novelId = data.novel.id;
  const refresh = useCallback(
    () =>
      run(async () =>
        setList(
          await client.call<Proposal[]>('listProposals', {
            novelId,
            status: 'pending',
          }),
        ),
      ),
    [run, client, novelId],
  );
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const extract = () =>
    run(async () => {
      if (!chapterId) return;
      await client.call('extractChapter', { chapterId });
      setList(
        await client.call<Proposal[]>('listProposals', {
          novelId: data.novel.id,
          status: 'pending',
        }),
      );
    });
  const resolve = (id: Id, action: 'accept' | 'reject', payload?: unknown) =>
    run(async () => {
      await client.call('resolveProposal', { id, action, payload });
      setList(
        await client.call<Proposal[]>('listProposals', {
          novelId: data.novel.id,
          status: 'pending',
        }),
      );
      await reload();
    });
  const chapter = chapterId ? data.chapters.find((c) => c.id === chapterId) : null;
  return (
    <div>
      <ErrorLine error={error} />
      <p className="mb-[var(--space-2)] text-[length:var(--text-label)] text-muted-foreground">
        一章写完后，让记录员读一遍，把这一章带来的变化（摘要、人物状态、新条目、伏笔）列出来。你确认过的才会写进设定集，后面的章节才会用到。
      </p>
      <Button small kind="primary" onClick={() => void extract()} disabled={busy || !chapter}>
        {busy ? '读稿中…' : chapter ? `回写第 ${chapter.idx} 章` : '先选一个场景'}
      </Button>
      <div className="mt-[var(--space-3)]">
        {list.length === 0 ? (
          <p className="text-[length:var(--text-label)] text-muted-foreground">
            没有待确认的变更。
          </p>
        ) : null}
        {list.map((p) => (
          <ProposalRow
            key={p.id}
            p={p}
            data={data}
            busy={busy}
            onResolve={(id, a, p) => void resolve(id, a, p)}
          />
        ))}
      </div>
    </div>
  );
}

function ProposalRow({
  p,
  data,
  busy,
  onResolve,
}: {
  p: Proposal;
  data: LoadedNovel;
  busy: boolean;
  onResolve: (id: Id, a: 'accept' | 'reject', payload?: unknown) => void;
}) {
  const chap = data.chapters.find((c) => c.id === p.chapterId);
  const [summary, setSummary] = useState(p.kind === 'chapter_summary' ? p.payload.summary : '');
  let body: React.ReactNode;
  switch (p.kind) {
    case 'chapter_summary':
      body = <TextArea rows={5} value={summary} onChange={setSummary} />;
      break;
    case 'fact_set':
      body = (
        <span>
          {p.payload.entityName} 的「{p.payload.attribute}」：
          {p.payload.oldValue ? (
            <>
              <s className="text-muted-foreground">{p.payload.oldValue}</s> →{' '}
            </>
          ) : null}
          {p.payload.value}
          {p.payload.secret ? '（读者暂不知道）' : ''}
          {!p.payload.entityId ? <span className="text-amber-600">（先确认新条目）</span> : null}
        </span>
      );
      break;
    case 'entity_add':
      body = (
        <span>
          新条目：{p.payload.name}（{p.payload.summary}）
        </span>
      );
      break;
    case 'thread_add':
      body = (
        <span>
          新伏笔：{p.payload.title}，{p.payload.description}
        </span>
      );
      break;
    case 'thread_note':
      body = (
        <span>
          伏笔「{p.payload.title}」有进展：{p.payload.note}
        </span>
      );
      break;
    case 'thread_resolve':
      body = (
        <span>
          伏笔「{p.payload.title}」已回收：{p.payload.note}
        </span>
      );
      break;
  }
  return (
    <div className="mb-[var(--space-2)] rounded border border-border p-[var(--space-2)] text-[length:var(--text-label)]">
      <div className="mb-[var(--space-1)] text-muted-foreground">第 {chap?.idx} 章</div>
      <div className="mb-[var(--space-1)]">{body}</div>
      <Button
        small
        kind="primary"
        disabled={busy}
        onClick={() =>
          onResolve(p.id, 'accept', p.kind === 'chapter_summary' ? { summary } : undefined)
        }
      >
        确认
      </Button>
      <Button small disabled={busy} onClick={() => onResolve(p.id, 'reject')}>
        不要
      </Button>
    </div>
  );
}

function Versions({ sceneId, onRestored }: { sceneId: Id; onRestored: () => void }) {
  const client = useClient();
  const { run, error } = useAction();
  const [list, setList] = useState<SceneVersion[]>([]);
  const [open, setOpen] = useState<Id | null>(null);
  useEffect(() => {
    void run(async () => setList(await client.call<SceneVersion[]>('listVersions', { sceneId })));
  }, [run, client, sceneId]);
  const label = {
    ai: 'AI 写的',
    partial: '中途停止',
    user: '你改之前',
    revise: '改写后',
    restore: '恢复的',
  } as const;
  return (
    <div>
      <ErrorLine error={error} />
      {list.length === 0 ? (
        <p className="text-[length:var(--text-label)] text-muted-foreground">
          还没有版本记录。每次生成、改写、恢复都会自动存一个。
        </p>
      ) : null}
      {list.map((v) => (
        <div
          key={v.id}
          className="mb-[var(--space-2)] border-b border-border pb-[var(--space-2)] text-[length:var(--text-label)]"
        >
          <div className="flex items-center gap-[var(--space-2)]">
            <span className="flex-1">
              {new Date(v.createdAt).toLocaleString()} · {label[v.origin]} ·{' '}
              {v.text.replace(/\s/gu, '').length} 字
            </span>
            <Button small onClick={() => setOpen(open === v.id ? null : v.id)}>
              {open === v.id ? '收起' : '看看'}
            </Button>
            <Button
              small
              onClick={() =>
                void run(async () => {
                  await client.call('restoreVersion', { versionId: v.id });
                  onRestored();
                  setList(await client.call<SceneVersion[]>('listVersions', { sceneId }));
                })
              }
            >
              恢复
            </Button>
          </div>
          {open === v.id ? (
            <pre className="mt-[var(--space-1)] max-h-64 overflow-auto whitespace-pre-wrap font-serif">
              {v.text}
            </pre>
          ) : null}
        </div>
      ))}
    </div>
  );
}
