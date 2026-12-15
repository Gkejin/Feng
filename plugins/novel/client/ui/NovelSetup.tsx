/** 作品设定：一句话故事、类型基调、视角、文风说明与样本、套话表、预算。 */
import { useState } from 'react';
import type { Issue, Novel, PointOfView, StyleSample } from '../../src/core/types';
import {
  Button,
  ErrorLine,
  Field,
  Modal,
  Select,
  TextArea,
  TextInput,
  lines,
  useAction,
  useClient,
} from './kit';

const POV: { value: PointOfView; label: string }[] = [
  { value: 'third_limited', label: '第三人称限知（跟着一个人看）' },
  { value: 'first', label: '第一人称' },
  { value: 'third_omniscient', label: '第三人称全知' },
];

export function NovelSetup({
  novel,
  onClose,
  onSaved,
  onDeleted,
}: {
  novel: Novel;
  onClose: () => void;
  onSaved: () => void;
  onDeleted: () => void;
}) {
  const client = useClient();
  const { run, error, busy } = useAction();
  const [n, setN] = useState<Novel>(novel);
  const [extra, setExtra] = useState(novel.settings.extraPhrases.join('\n'));
  const [allow, setAllow] = useState(novel.settings.allowPhrases.join('\n'));
  const [trial, setTrial] = useState<{ text: string; issues: Issue[] } | null>(null);
  const [idea, setIdea] = useState('');
  const [premises, setPremises] = useState<
    { logline: string; genre: string; tone: string; hook: string }[] | null
  >(null);

  const patch = (): Partial<Novel> => ({
    title: n.title,
    logline: n.logline,
    genre: n.genre,
    tone: n.tone,
    audience: n.audience,
    pov: n.pov,
    tense: n.tense,
    targetWords: n.targetWords,
    styleGuide: n.styleGuide,
    styleSamples: n.styleSamples.filter((s) => s.text.trim()),
    settings: { ...n.settings, extraPhrases: lines(extra), allowPhrases: lines(allow) },
  });
  const save = () =>
    run(async () => {
      const next = await client.call<Novel>('updateNovel', { id: n.id, patch: patch() });
      setN(next);
      onSaved();
      return next;
    });
  const setSample = (i: number, s: Partial<StyleSample>) =>
    setN({ ...n, styleSamples: n.styleSamples.map((x, j) => (j === i ? { ...x, ...s } : x)) });

  return (
    <Modal title="作品设定" onClose={onClose} wide>
      <ErrorLine error={error} />
      <Field label="书名">
        <TextInput value={n.title} onChange={(title) => setN({ ...n, title })} />
      </Field>
      <Field
        label="一句话故事"
        hint="谁，想要什么，被什么挡住，失败的代价是什么。这句话会放进每一次执笔。"
      >
        <TextArea rows={2} value={n.logline} onChange={(logline) => setN({ ...n, logline })} />
      </Field>
      <details className="mb-[var(--space-3)] text-[length:var(--text-label)]">
        <summary className="cursor-pointer text-muted-foreground">
          还没想好？让策划给几个方向
        </summary>
        <div className="mt-[var(--space-2)]">
          <TextArea
            rows={2}
            value={idea}
            onChange={setIdea}
            placeholder="随便写个念头，比如：雾港小城，码头工人卷进走私案"
          />
          <Button
            small
            disabled={busy || !idea.trim()}
            onClick={() =>
              void run(async () => setPremises(await client.call('suggestPremises', { idea })))
            }
          >
            {busy ? '想着呢…' : '给我三个方向'}
          </Button>
          {premises?.map((p, i) => (
            <div
              key={i}
              className="mt-[var(--space-2)] rounded border border-border p-[var(--space-2)]"
            >
              <div>{p.logline}</div>
              <div className="text-muted-foreground">
                {p.genre} · {p.tone} · {p.hook}
              </div>
              <Button
                small
                onClick={() =>
                  setN({
                    ...n,
                    logline: p.logline,
                    genre: p.genre || n.genre,
                    tone: p.tone || n.tone,
                  })
                }
              >
                用这个
              </Button>
            </div>
          ))}
        </div>
      </details>
      <div className="grid grid-cols-2 gap-[var(--space-2)]">
        <Field label="类型">
          <TextInput value={n.genre} onChange={(genre) => setN({ ...n, genre })} />
        </Field>
        <Field label="基调" hint="比如：冷峻、克制、带点黑色幽默">
          <TextInput value={n.tone} onChange={(tone) => setN({ ...n, tone })} />
        </Field>
        <Field label="视角">
          <Select value={n.pov} options={POV} onChange={(pov) => setN({ ...n, pov })} />
        </Field>
        <Field label="时态与叙述" hint="比如：过去时，近距离">
          <TextInput value={n.tense} onChange={(tense) => setN({ ...n, tense })} />
        </Field>
        <Field label="读者">
          <TextInput value={n.audience} onChange={(audience) => setN({ ...n, audience })} />
        </Field>
        <Field label="目标总字数">
          <TextInput
            type="number"
            value={String(n.targetWords)}
            onChange={(v) => setN({ ...n, targetWords: Number(v) || 0 })}
          />
        </Field>
      </div>

      <h3 className="mt-[var(--space-2)] mb-[var(--space-1)] text-[length:var(--text-base)] font-medium">
        文风
      </h3>
      <p className="mb-[var(--space-2)] text-[length:var(--text-label)] text-muted-foreground">
        贴两三段你喜欢的文字（自己的或喜欢的作者的，每段几百字）。最管用的不是形容词，而是样本：模型会照着节奏和用词写。勾选“放进执笔”的样本会作为参照（最多两段），不会被照抄。
      </p>
      {n.styleSamples.map((s, i) => (
        <div
          key={s.id}
          className="mb-[var(--space-2)] rounded border border-border p-[var(--space-2)]"
        >
          <div className="flex items-center gap-[var(--space-2)]">
            <TextInput
              value={s.title}
              onChange={(title) => setSample(i, { title })}
              placeholder="出处或备注"
            />
            <label className="flex shrink-0 items-center gap-[var(--space-1)] text-[length:var(--text-label)]">
              <input
                type="checkbox"
                checked={s.useInContext}
                onChange={(e) => setSample(i, { useInContext: e.target.checked })}
              />
              放进执笔
            </label>
            <Button
              small
              kind="danger"
              onClick={() => setN({ ...n, styleSamples: n.styleSamples.filter((_, j) => j !== i) })}
            >
              删
            </Button>
          </div>
          <TextArea rows={5} value={s.text} onChange={(text) => setSample(i, { text })} />
        </div>
      ))}
      <Button
        small
        onClick={() =>
          setN({
            ...n,
            styleSamples: [
              ...n.styleSamples,
              {
                id: `s${Date.now().toString(36)}`,
                title: '',
                text: '',
                useInContext: n.styleSamples.length < 2,
              },
            ],
          })
        }
      >
        加一段样本
      </Button>
      <Field
        label="文风说明"
        hint="可以自己写，也可以让模型从样本里总结，再由你改。具体的做法比形容词有用，比如“对话不加‘他说道’以外的说话动词”。"
      >
        <TextArea
          rows={6}
          value={n.styleGuide}
          onChange={(styleGuide) => setN({ ...n, styleGuide })}
        />
      </Field>
      <div className="mb-[var(--space-3)] flex gap-[var(--space-2)]">
        <Button
          small
          disabled={busy}
          onClick={() =>
            void run(async () => {
              await save();
              const r = await client.call<{ styleGuide: string }>('buildStyleGuide', {
                novelId: n.id,
              });
              setN((cur) => ({ ...cur, styleGuide: r.styleGuide }));
            })
          }
        >
          从样本总结
        </Button>
        <Button
          small
          disabled={busy}
          onClick={() =>
            void run(async () => {
              await save();
              setTrial(await client.call('styleTrial', { novelId: n.id }));
            })
          }
        >
          {busy ? '试写中…' : '试写三百字看看'}
        </Button>
      </div>
      {trial ? (
        <div className="mb-[var(--space-3)] rounded bg-muted p-[var(--space-2)] text-[length:var(--text-base)]">
          <p className="whitespace-pre-wrap font-serif">{trial.text}</p>
          {trial.issues.length ? (
            <p className="mt-[var(--space-2)] text-[length:var(--text-label)] text-amber-700">
              检查发现 {trial.issues.length} 处 AI 腔：
              {trial.issues
                .slice(0, 5)
                .map((i) => (i.quote === undefined || i.quote === '' ? i.message : i.quote))
                .join('；')}
            </p>
          ) : (
            <p className="mt-[var(--space-2)] text-[length:var(--text-label)] text-muted-foreground">
              本地检查没发现明显 AI 腔。
            </p>
          )}
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-[var(--space-2)]">
        <Field label="额外禁用的说法" hint="每行一条，追加到内置套话表。">
          <TextArea rows={3} value={extra} onChange={setExtra} />
        </Field>
        <Field label="放行的说法" hint="每行一条。你的书里就需要的词，不再标红。">
          <TextArea rows={3} value={allow} onChange={setAllow} />
        </Field>
        <Field label="场景默认字数">
          <TextInput
            type="number"
            value={String(n.settings.sceneTargetWords)}
            onChange={(v) =>
              setN({ ...n, settings: { ...n.settings, sceneTargetWords: Number(v) || 0 } })
            }
          />
        </Field>
        <Field
          label="执笔上下文预算（token）"
          hint="越大越贵，也越容易让模型分心。一万二左右通常够用。"
        >
          <TextInput
            type="number"
            value={String(n.settings.contextBudget)}
            onChange={(v) =>
              setN({ ...n, settings: { ...n.settings, contextBudget: Number(v) || 0 } })
            }
          />
        </Field>
      </div>
      <div className="flex gap-[var(--space-2)]">
        <Button
          kind="primary"
          disabled={busy}
          onClick={() => void save().then((r) => r && onClose())}
        >
          保存
        </Button>
        <Button
          kind="danger"
          onClick={() => {
            if (window.confirm(`删除《${n.title}》和它的全部内容？这一步不能撤销。`))
              void run(async () => {
                await client.call('deleteNovel', { id: n.id });
                onDeleted();
              });
          }}
        >
          删除作品
        </Button>
      </div>
    </Modal>
  );
}
