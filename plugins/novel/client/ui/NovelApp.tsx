/** 插件根组件：作品选择 + 三栏（大纲/设定 · 正文 · 场景卡与检查）。 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { FoldLabel, listPhase, NoticeFrame, PageActions } from '@host';
import type { ContextOverrides, Id, Issue, Novel } from '../../src/core/types';
import { createNovelClient, type NovelClient, type NovelTransport } from './client';
import {
  Button,
  ClientContext,
  ErrorLine,
  Field,
  Modal,
  TextArea,
  TextInput,
  useAction,
  useClient,
} from './kit';
import { NovelSetup } from './NovelSetup';
import { RightPanel, type RightTab } from './RightPanel';
import { SceneEditor, type EditorHandle } from './SceneEditor';
import { SettingsDialog } from './SettingsDialog';
import { Sidebar } from './Sidebar';
import { useNovel } from './useNovel';

export interface NovelAppProps {
  /** 直接给客户端，或者给宿主（风的 useHost()），二选一。 */
  client?: NovelClient | undefined;
  transport?: NovelTransport | undefined;
  /** 打开时直接进入的作品。 */
  initialNovelId?: Id | undefined;
}

export function NovelApp(props: NovelAppProps) {
  const client = useMemo(() => {
    if (props.client) return props.client;
    if (props.transport) return createNovelClient(props.transport);
    throw new Error('NovelApp 需要 client 或 transport');
  }, [props.client, props.transport]);
  return (
    <ClientContext.Provider value={client}>
      <Shell initialNovelId={props.initialNovelId ?? null} />
    </ClientContext.Provider>
  );
}

const NO_OVERRIDES: ContextOverrides = { pinned: [], excluded: [] };

/** 「最近删除」里的一部：后端带上 purgeAt（到这个时刻彻底删）。 */
type TrashedNovel = Novel & { readonly purgeAt: string };

const DAY_MS = 24 * 60 * 60 * 1000;

/** 离彻底删除还剩几天，不足一天按 1 天说。 */
export function daysLeft(purgeAt: string, now: number): number {
  const at = Date.parse(purgeAt);
  if (!Number.isFinite(at)) return 1;
  return Math.max(1, Math.ceil((at - now) / DAY_MS));
}

function Shell({ initialNovelId }: { initialNovelId: Id | null }) {
  const client = useClient();
  const [novelId, setNovelId] = useState<Id | null>(initialNovelId);
  const [novels, setNovels] = useState<Novel[] | null>(null);
  const [trashedNovels, setTrashedNovels] = useState<TrashedNovel[]>([]);
  const [settings, setSettings] = useState(false);
  const { run, error } = useAction();
  const loadList = useCallback(
    () =>
      run(async () => {
        setNovels(await client.call<Novel[]>('listNovels'));
        setTrashedNovels(await client.call<TrashedNovel[]>('listTrashedNovels'));
      }),
    [run, client],
  );
  useEffect(() => {
    void loadList();
  }, [loadList]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-foreground">
      {/* 页名「写小说」由宿主统一页头写一次；这两个按钮放进页头右侧（走查第 48 条）。不在风的整页里时就地排一行。 */}
      <PageActions>
        {novelId ? (
          <Button
            small
            onClick={() => {
              setNovelId(null);
              void loadList();
            }}
          >
            作品列表
          </Button>
        ) : null}
        <Button small onClick={() => setSettings(true)}>
          模型与用量
        </Button>
      </PageActions>
      <ErrorLine error={error} />
      {novelId ? (
        <Workspace
          key={novelId}
          novelId={novelId}
          onLeave={() => {
            setNovelId(null);
            void loadList();
          }}
        />
      ) : (
        <NovelList
          novels={novels}
          trashedNovels={trashedNovels}
          onOpen={setNovelId}
          onCreated={(id) => setNovelId(id)}
          onChanged={() => void loadList()}
        />
      )}
      {settings ? <SettingsDialog onClose={() => setSettings(false)} /> : null}
    </div>
  );
}

function NovelList({
  novels,
  trashedNovels,
  onOpen,
  onCreated,
  onChanged,
}: {
  /** null：还在读，显示读取中，不说「还没有作品」（走查第 47 条：加载中不显示空）。 */
  novels: Novel[] | null;
  /** 「最近删除」里的作品：列表底部折叠着，每部能恢复（复审 R13）。 */
  trashedNovels: TrashedNovel[];
  onOpen: (id: Id) => void;
  onCreated: (id: Id) => void;
  /** 删了、撤销了：重读作品列表。 */
  onChanged: () => void;
}) {
  const client = useClient();
  const { run, error, busy } = useAction();
  const [creating, setCreating] = useState(false);
  /** 哪部作品的「⋯」菜单开着；confirm 是已点「删除作品」、在等确认。 */
  const [menu, setMenu] = useState<{ id: Id; confirm: boolean } | null>(null);
  /** 刚删掉的那部：底部提示条带「撤销」。 */
  const [trashed, setTrashed] = useState<Novel | null>(null);
  const trash = (n: Novel): void => {
    void run(async () => {
      await client.call('trashNovel', { id: n.id });
      setMenu(null);
      setTrashed(n);
      onChanged();
    });
  };
  const restore = (n: Novel): void => {
    void run(async () => {
      await client.call('restoreNovel', { id: n.id });
      setTrashed((shown) => (shown?.id === n.id ? null : shown));
      onChanged();
    });
  };
  const now = Date.now();
  const [title, setTitle] = useState('');
  const [logline, setLogline] = useState('');
  const phase = listPhase({ loaded: novels !== null, count: novels?.length ?? 0 });
  return (
    <div className="novel-list-scroll">
      <div className="page-content novel-list">
        <PageActions>
          <Button kind="primary" onClick={() => setCreating(true)}>
            新建作品
          </Button>
        </PageActions>
        <ErrorLine error={error} />
        {phase === 'loading' ? (
          <p
            className="text-[length:var(--text-base)] text-muted-foreground"
            role="status"
            aria-busy="true"
          >
            正在读作品列表…
          </p>
        ) : phase === 'empty' || novels === null ? (
          <p className="text-[length:var(--text-base)] text-muted-foreground">
            还没有作品。新建一部，先在“模型与用量”里接上你的 API。
          </p>
        ) : (
          novels.map((n) => (
            <div
              key={n.id}
              className="novel-card mb-[var(--space-2)] rounded border border-border"
              data-novel-id={n.id}
              onContextMenu={(event) => {
                // 右键也能出菜单，和左栏对话行一样。
                event.preventDefault();
                setMenu({ id: n.id, confirm: false });
              }}
            >
              <div className="flex items-start">
                <button
                  type="button"
                  onClick={() => onOpen(n.id)}
                  className="block min-w-0 flex-1 p-[var(--space-3)] text-left hover:bg-muted"
                >
                  <div className="font-medium">{n.title}</div>
                  <div className="text-[length:var(--text-label)] text-muted-foreground">
                    {n.logline || '（还没写一句话故事）'}
                  </div>
                </button>
                <button
                  type="button"
                  className="m-[var(--space-2)] rounded px-[var(--space-2)] py-[var(--space-1)] text-muted-foreground hover:bg-muted"
                  aria-label={`「${n.title}」的操作`}
                  aria-expanded={menu?.id === n.id}
                  onClick={() => setMenu(menu?.id === n.id ? null : { id: n.id, confirm: false })}
                >
                  ⋯
                </button>
              </div>
              {menu?.id === n.id ? (
                menu.confirm ? (
                  <div
                    className="flex flex-wrap items-center gap-[var(--space-2)] border-t border-border px-[var(--space-3)] py-[var(--space-2)]"
                    role="group"
                    aria-label={`确认删除「${n.title}」`}
                  >
                    <span className="flex-1 text-[length:var(--text-label)]">
                      删除「{n.title}」？设定、大纲和正文一起移到下面的「最近删除」，7 天内能恢复
                    </span>
                    <Button kind="danger" disabled={busy} onClick={() => trash(n)}>
                      删除
                    </Button>
                    <Button onClick={() => setMenu(null)}>不删</Button>
                  </div>
                ) : (
                  <div
                    className="flex gap-[var(--space-2)] border-t border-border px-[var(--space-3)] py-[var(--space-2)]"
                    role="group"
                    aria-label={`「${n.title}」的操作`}
                  >
                    <Button kind="danger" onClick={() => setMenu({ id: n.id, confirm: true })}>
                      删除作品
                    </Button>
                  </div>
                )
              ) : null}
            </div>
          ))
        )}
        {trashedNovels.length > 0 ? (
          <details className="novel-trash mt-[var(--space-4)]" data-testid="novel-trash">
            <summary className="cursor-pointer text-[length:var(--text-label)] text-muted-foreground">
              <FoldLabel label="最近删除" count={trashedNovels.length} unit="部" />
            </summary>
            <ul className="mt-[var(--space-2)]" aria-label="最近删除的作品">
              {trashedNovels.map((n) => (
                <li
                  key={n.id}
                  className="flex items-center gap-[var(--space-2)] border-b border-border py-[var(--space-2)]"
                >
                  <span className="min-w-0 flex-1 truncate">{n.title}</span>
                  <span className="text-[length:var(--text-sm)] text-muted-foreground">
                    {daysLeft(n.purgeAt, now)} 天后彻底删除
                  </span>
                  <Button small disabled={busy} onClick={() => restore(n)}>
                    恢复
                  </Button>
                </li>
              ))}
            </ul>
          </details>
        ) : null}
        {trashed !== null ? (
          <NoticeFrame className="app-notice" role="status">
            <span className="app-notice-text">
              已删除「{trashed.title}」，7 天内可以撤销，也能在「最近删除」里恢复
            </span>
            <button
              type="button"
              className="link-btn"
              disabled={busy}
              onClick={() => restore(trashed)}
            >
              撤销
            </button>
            <button
              type="button"
              className="link-btn app-notice-close"
              onClick={() => setTrashed(null)}
            >
              关上
            </button>
          </NoticeFrame>
        ) : null}
        {creating ? (
          <Modal title="新建作品" onClose={() => setCreating(false)}>
            <ErrorLine error={error} />
            <Field label="书名">
              <TextInput value={title} onChange={setTitle} />
            </Field>
            <Field label="一句话故事（可以以后再写）">
              <TextArea rows={2} value={logline} onChange={setLogline} />
            </Field>
            <Button
              kind="primary"
              disabled={busy || !title.trim()}
              onClick={() =>
                void run(async () => {
                  const n = await client.call<Novel>('createNovel', {
                    data: { title: title.trim(), logline },
                  });
                  onCreated(n.id);
                })
              }
            >
              创建
            </Button>
          </Modal>
        ) : null}
      </div>
    </div>
  );
}

function Workspace({ novelId, onLeave }: { novelId: Id; onLeave: () => void }) {
  const { data, error, reload } = useNovel(novelId);
  const [sceneId, setSceneId] = useState<Id | null>(null);
  const [tab, setTab] = useState<RightTab>('card');
  const [overrides, setOverrides] = useState<ContextOverrides>(NO_OVERRIDES);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [textRev, setTextRev] = useState(0);
  const [setup, setSetup] = useState(false);
  const [editor, setEditor] = useState<EditorHandle | null>(null);

  // 场景被删了就清掉选择。
  useEffect(() => {
    if (data && sceneId && !data.scenes.some((s) => s.id === sceneId)) setSceneId(null);
  }, [data, sceneId]);

  if (!data)
    return (
      <div className="p-[var(--space-4)] text-[length:var(--text-base)] text-muted-foreground">
        {error ?? '打开中…'}
      </div>
    );
  const select = (id: Id) => {
    setSceneId(id);
    setIssues([]);
    setOverrides(NO_OVERRIDES);
  };
  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex w-72 shrink-0 flex-col border-r border-border">
        <button
          type="button"
          className="border-b border-border px-[var(--space-3)] py-[var(--space-2)] text-left text-[length:var(--text-base)] font-medium hover:bg-muted"
          onClick={() => setSetup(true)}
          title="书名、一句话故事、文风"
        >
          《{data.novel.title}》
          <span className="ml-[var(--space-1)] text-[length:var(--text-label)] font-normal text-muted-foreground">
            设定
          </span>
        </button>
        <div className="min-h-0 flex-1">
          <Sidebar data={data} sceneId={sceneId} onSelectScene={select} reload={reload} />
        </div>
      </div>
      <main className="min-w-0 flex-1">
        {sceneId ? (
          <SceneEditor
            key={`${sceneId}:${textRev}`}
            sceneId={sceneId}
            overrides={overrides}
            onIssues={(i) => {
              setIssues(i);
              if (i.length) setTab('checks');
            }}
            onChanged={() => void reload()}
            registerHandle={setEditor}
          />
        ) : (
          <div className="p-[var(--space-6)] text-[length:var(--text-base)] text-muted-foreground">
            <p className="mb-[var(--space-2)]">从左边选一个场景开始。推荐的顺序：</p>
            <ol className="list-decimal space-y-[var(--space-1)] pl-[calc(var(--space-1)*5)]">
              <li>在“设定”里写一句话故事，贴两段文风样本。</li>
              <li>在“设定集”里建主要人物、地点和硬规则。</li>
              <li>在“大纲”里建章，把每章拆成场景，填好场景卡。</li>
              <li>写一场，看检查结果，改；一章写完，点“定稿”回写人物状态和伏笔。</li>
            </ol>
          </div>
        )}
      </main>
      <RightPanel
        data={data}
        sceneId={sceneId}
        tab={tab}
        onTab={setTab}
        overrides={overrides}
        onOverrides={setOverrides}
        issues={issues}
        onIssues={setIssues}
        editor={editor}
        reload={reload}
        onSceneTextChanged={() => {
          setTextRev((r) => r + 1);
          void reload();
        }}
      />
      {setup ? (
        <NovelSetup
          novel={data.novel}
          onClose={() => setSetup(false)}
          onSaved={() => void reload()}
          onDeleted={onLeave}
        />
      ) : null}
    </div>
  );
}
