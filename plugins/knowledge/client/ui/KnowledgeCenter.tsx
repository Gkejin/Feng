import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  controlledFileCommand,
  getSettings,
  knowledgeCommand,
  knowledgeRecommendCommand,
  patchSettings,
  pickFolder,
  PluginSettings,
  requestMemoryDraft,
  usePluginSettingPending,
} from '@host';
import {
  ClippedText,
  KnowledgeAsk,
  MEMORY_OFF,
  openPluginCenter,
  sameFolder,
} from './KnowledgeAsk';
import { cardExcerpt, notesSummary, plainExcerpt } from './excerpt';
import { knowledgeFailure, plainReason, stillShowing } from './knowledge-failure';
import {
  askBelongsTo,
  clearLastAsk,
  forgetTab,
  initialTab,
  lastAsk,
  rememberTab,
  type KnowledgeTab,
} from './session';
import './knowledge-center.css';

/** 资料文件夹相关的报错说不清原因时，接在后面的下一步。 */
const FOLDER_HINT = '点上面的「换一个文件夹」看看选对没有';

/** 打开、定位、复制路径、拖出文件没成的那句；外壳回的原因里已经说了怎么办，就不再补下一步。 */
export function fileActionFailure(what: string, raw: unknown): string {
  const reason = plainReason(raw);
  return /再试|稍后|重启|重新|再操作/u.test(reason)
    ? `${what}：${reason}`
    : `${what}：${reason}。确认文件还在资料文件夹里，再试一次`;
}

interface NoteNode {
  readonly id: string;
  readonly title: string;
  readonly path: string;
  readonly text: string;
  readonly links: readonly string[];
}

interface NoteLink {
  readonly source: string;
  readonly target: string;
}

interface ImageRow {
  readonly path: string;
  readonly name: string;
  readonly kind: 'image' | 'design';
  readonly width: number;
  readonly height: number;
  readonly color: string;
  readonly style: string;
  readonly thumbnail: string;
}

type FileAction = 'open' | 'reveal' | 'copyPath' | 'drag';
/** 报错「没能…」后面接的那件事，跟按钮上的字走。 */
const FILE_ACTION_TEXT: Readonly<Record<FileAction, string>> = {
  open: '打开这个文件',
  reveal: '在文件夹里显示它',
  copyPath: '复制它的位置',
  drag: '拖出这个文件',
};

interface RelatedNote {
  readonly path: string;
  readonly title: string;
  readonly reasons: readonly string[];
}

/** 一篇笔记旁边最多列几篇相关的。 */
const RELATED_LIMIT = 8;

/** 摘要：去掉和标题重复的一级标题，再把 Markdown 记号去掉成纯文字（见 excerpt.ts）。 */
function excerptOf(node: NoteNode): string {
  return plainExcerpt(node.text, node.title);
}

/** 底下那行提示：done 是做完了，error 是出错，出错用警示色并立刻读出来。 */
interface Notice {
  readonly text: string;
  readonly error: boolean;
}

const NO_NOTICE: Notice = { text: '', error: false };

/** 受控文件命令里知识库这个来源的名字，和壳里登记的一致。 */
const KNOWLEDGE_FILE_SOURCE = '知识库';

/** 颜色的值是图片分析给的英文名，筛选照它传给后端；界面只显示中文名。 */
const COLORS: readonly { readonly value: string; readonly label: string }[] = [
  { value: 'red', label: '红色' },
  { value: 'orange', label: '橙色' },
  { value: 'yellow', label: '黄色' },
  { value: 'green', label: '绿色' },
  { value: 'cyan', label: '青色' },
  { value: 'blue', label: '蓝色' },
  { value: 'purple', label: '紫色' },
  { value: 'pink', label: '粉色' },
  { value: 'black', label: '黑色' },
  { value: 'white', label: '白色' },
  { value: 'gray', label: '灰色' },
];
const STYLES = ['鲜艳', '柔和', '明亮', '暗色', '黑白'];

const colorName = (value: string): string =>
  COLORS.find((item) => item.value === value)?.label ?? value;

const extensionLabel = (name: string): string => {
  const dot = name.lastIndexOf('.');
  const ext = dot === -1 ? '' : name.slice(dot + 1).toUpperCase();
  return ext === '' ? '文件' : ext;
};

const dimensionLabel = (image: ImageRow): string =>
  image.width > 0 && image.height > 0 ? `${image.width} × ${image.height}` : '尺寸未知';

/** 图片卡上那行：类型、尺寸、颜色、风格；没分析出来的那段不写，不拿「—」占位。 */
const imageMeta = (image: ImageRow): string =>
  [
    image.kind === 'design' ? '设计稿' : '',
    dimensionLabel(image),
    colorName(image.color),
    image.style,
  ]
    .filter((part) => part !== '')
    .join(' · ');

/** 路径最后一级的文件夹名；盘符根目录（D:\）原样给。 */
function folderName(path: string): string {
  const parts = path.split(/[\\/]+/).filter((part) => part !== '');
  return parts.length <= 1 ? path : (parts[parts.length - 1] ?? path);
}

/** 资料在资料文件夹里的位置：去掉资料文件夹那一段；不在里面的原样给。整条路径放悬停提示。 */
function insideFolder(directory: string, path: string): string {
  const base = directory.replace(/[\\/]+$/u, '');
  if (base === '' || path.length <= base.length) return path;
  const rest = path.slice(base.length);
  if (path.slice(0, base.length).toLocaleLowerCase() !== base.toLocaleLowerCase()) return path;
  return /^[\\/]/u.test(rest) ? rest.replace(/^[\\/]+/u, '') : path;
}

/** onNavigate：从资料库跳去别处（比如和风的对话）时，由外面关掉资料库。 */
export function KnowledgeCenter({
  onNavigate: closeDialog,
}: { readonly onNavigate?: () => void } = {}) {
  const [directory, setDirectory] = useState('');
  // 读到的资料文件夹：设置那边改了，回到别的页签时拿它比，变了就换。
  const directoryRef = useRef('');
  // 重开时回到上次那页（交给风回答、存进记忆跳走后），没记过且有上一次问答就开「问答」。
  const [tab, setTabState] = useState<KnowledgeTab>(initialTab);
  useEffect(() => {
    forgetTab();
  }, []);
  // 跳去风、记忆前记下这页，重开时回到这里。
  const onNavigate =
    closeDialog === undefined
      ? undefined
      : (): void => {
          rememberTab(tab);
          closeDialog();
        };
  const [notice, setNoticeState] = useState<Notice>(NO_NOTICE);
  const setNotice = useCallback((text: string): void => setNoticeState({ text, error: false }), []);
  const failNotice = useCallback((text: string): void => setNoticeState({ text, error: true }), []);
  // 切页签清掉上一页留下的提示，免得在别的页看到不相干的话。
  const setTab = useCallback((next: KnowledgeTab): void => {
    setTabState(next);
    setNoticeState(NO_NOTICE);
  }, []);
  // 设置页搜索点了「在资料库 › 设置」：切到设置分区，PluginSettings 滚到那一项。
  const settingPending = usePluginSettingPending();
  useEffect(() => {
    if (settingPending) setTab('settings');
  }, [settingPending, setTab]);
  const [nodes, setNodes] = useState<readonly NoteNode[]>([]);
  const [links, setLinks] = useState<readonly NoteLink[]>([]);
  const [images, setImages] = useState<readonly ImageRow[]>([]);
  // 「全部资料」和「图片搜索」各用各的搜索词。
  const [query, setQuery] = useState('');
  const [imageQuery, setImageQuery] = useState('');
  const [color, setColor] = useState('');
  const [style, setStyle] = useState('');
  const [loading, setLoading] = useState(false);
  // 分清「还没读过」和「读了但是空的」，空列表才说得出该怎么办。
  const [notesScanned, setNotesScanned] = useState(false);
  const [imagesSearched, setImagesSearched] = useState(false);
  // 上次搜图带没带条件：没带条件还是空的，是文件夹里本来没图，不叫人换条件。
  const [imagesFiltered, setImagesFiltered] = useState(false);
  // 一排卡片里同名的按钮靠卡片标题区分：按钮的读屏说明指向那张卡的标题。
  const cardId = useId();
  /** 正在看的那篇；null 是在看全部笔记的列表。 */
  const [openId, setOpenId] = useState<string | null>(null);
  // 此刻点开的是哪篇：相关笔记回来时拿它比，连点了别的就丢掉晚回的。
  const openRef = useRef<string | null>(null);
  useEffect(() => {
    openRef.current = openId;
  });
  /** 从哪几篇一路点过来的，「返回」按这个往回走。 */
  const [trail, setTrail] = useState<readonly string[]>([]);
  const [related, setRelated] = useState<readonly RelatedNote[] | null>(null);
  const [relatedError, setRelatedError] = useState('');

  // 换了文件夹：旧文件夹读进来的笔记、图片、正在看的那篇和上一次问答都不算数了。
  const applyDirectory = useCallback((next: string): void => {
    const previous = directoryRef.current;
    if (next === previous) return;
    directoryRef.current = next;
    setDirectory(next);
    const ask = lastAsk();
    if (ask !== null && !askBelongsTo(ask, next, previous)) clearLastAsk();
    if (previous === '') return;
    // 旧文件夹还在刷新、搜图的，按钮先放开；它晚回来的那份会被丢掉。
    setLoading(false);
    setNodes([]);
    setLinks([]);
    setNotesScanned(false);
    setImages([]);
    setImagesSearched(false);
    setImagesFiltered(false);
    setOpenId(null);
    setTrail([]);
    setRelated(null);
    setRelatedError('');
  }, []);

  // 打开时和每次换页签都读一次设置：在「设置」页签里换了文件夹，回到别的页就跟上。
  useEffect(() => {
    let alive = true;
    void getSettings()
      .then((view) => {
        const value = view.values['knowledge.directory'];
        if (alive && typeof value === 'string') applyDirectory(value);
      })
      .catch((error: unknown) => {
        if (!alive) return;
        failNotice(
          `没能读到资料文件夹的设置：${plainReason(error)}。点上面的「选择文件夹」重新选一次`,
        );
      });
    return () => {
      alive = false;
    };
    // 只在打开和换页签时读；applyDirectory、failNotice 都是不变的。
  }, [tab, applyDirectory, failNotice]);

  // 正在读的那一份：同一个文件夹又要读（自动读和选完文件夹当场读撞上）就跟着它，不叠请求。
  // quiet 是自动读：做完不报「刷新好了」；有人亲手要读的跟进来，就照常报。
  const scanningRef = useRef<{ dir: string; quiet: boolean; done: Promise<void> } | null>(null);

  const scanNotes = useCallback(
    async (dir: string = directory, quiet = false): Promise<void> => {
      if (dir === '') return;
      const running = scanningRef.current;
      if (running !== null && sameFolder(running.dir, dir)) {
        if (!quiet) running.quiet = false;
        return running.done;
      }
      setLoading(true);
      setNotice('');
      const current = { dir, quiet, done: Promise.resolve() };
      const run = async (): Promise<void> => {
        try {
          const result = (await knowledgeCommand({ op: 'graph', directory: dir })) as {
            nodes: NoteNode[];
            links: NoteLink[];
          };
          if (!sameFolder(dir, directoryRef.current)) return;
          setNodes(result.nodes);
          setLinks(result.links);
          setNotesScanned(true);
          // 篇数和连接数上面那行已经写着，这里只说做完了。
          if (!current.quiet) setNotice('资料刷新好了');
        } catch (error: unknown) {
          if (!sameFolder(dir, directoryRef.current)) return;
          failNotice(knowledgeFailure('没能读进资料', error, FOLDER_HINT));
        } finally {
          if (scanningRef.current === current) scanningRef.current = null;
          // 换了文件夹时 applyDirectory 已经放开按钮，晚回的这份不再动它（新文件夹可能正在刷）。
          if (sameFolder(dir, directoryRef.current)) setLoading(false);
        }
      };
      // 先登记再开跑：run 万一同步就结束，finally 也认得出是自己。
      scanningRef.current = current;
      current.done = run();
      return current.done;
    },
    [directory, setNotice, failNotice],
  );

  // 资料文件夹早就设好：打开资料库、换页签回来时还没读过这个文件夹，就自动读一次，不让人自己点「刷新资料」。
  // 同一页签里同一个文件夹只自动试一次，读失败不来回重试；换个页签回来再试。
  const autoScanRef = useRef<{ dir: string; tab: KnowledgeTab } | null>(null);
  useEffect(() => {
    if (directory === '' || notesScanned) return;
    const last = autoScanRef.current;
    if (last !== null && last.tab === tab && sameFolder(last.dir, directory)) return;
    autoScanRef.current = { dir: directory, tab };
    void scanNotes(directory, true);
  }, [directory, notesScanned, tab, scanNotes]);

  // 用系统窗口选文件夹，选好就记下来并当场读进来，不用再点一次「刷新资料」。
  const pickDirectory = async (): Promise<void> => {
    let chosen: string;
    try {
      chosen = await pickFolder('选放资料的文件夹');
    } catch (error: unknown) {
      failNotice(
        `没能打开选文件夹的窗口：${plainReason(error)}。再点一次「${directory === '' ? '选择文件夹' : '换一个文件夹'}」试试`,
      );
      return;
    }
    if (chosen === '') return;
    // 选文件夹是这里唯一写设置的地方；刷新资料、搜索图片只读不写，免得把设置页签刚改的值盖回去。
    try {
      await patchSettings({ 'knowledge.directory': chosen });
    } catch (error: unknown) {
      failNotice(`没能记下这个文件夹：${plainReason(error)}。再点一次「换一个文件夹」试试`);
      return;
    }
    applyDirectory(chosen);
    await scanNotes(chosen);
  };

  const scanImages = useCallback(async (): Promise<void> => {
    if (directory === '') return;
    const dir = directory;
    setLoading(true);
    setNotice('');
    try {
      const result = (await knowledgeCommand({
        op: 'images',
        directory: dir,
        query: imageQuery,
        color,
        style,
      })) as ImageRow[];
      if (!sameFolder(dir, directoryRef.current)) return;
      setImages(result);
      setImagesSearched(true);
      setImagesFiltered(imageQuery.trim() !== '' || color !== '' || style !== '');
      // 一张没找到时列表那里已经说了怎么办，底下不再报「找到 0 个」。
      setNotice(result.length === 0 ? '' : `找到 ${result.length} 个图片和设计稿`);
    } catch (error: unknown) {
      if (!sameFolder(dir, directoryRef.current)) return;
      failNotice(knowledgeFailure('没能搜索图片', error, FOLDER_HINT));
    } finally {
      if (sameFolder(dir, directoryRef.current)) setLoading(false);
    }
  }, [directory, imageQuery, color, style, setNotice, failNotice]);

  const runFileAction = async (id: string, action: FileAction, done: string): Promise<void> => {
    try {
      const result = await controlledFileCommand(KNOWLEDGE_FILE_SOURCE, id, action);
      if (result.ok) setNotice(done);
      else failNotice(fileActionFailure(`没能${FILE_ACTION_TEXT[action]}`, result.reason ?? ''));
    } catch (error: unknown) {
      failNotice(
        knowledgeFailure(
          `没能${FILE_ACTION_TEXT[action]}`,
          error,
          '确认它还在资料文件夹里，再试一次',
        ),
      );
    }
  };

  // 记忆管理接住了就关掉资料库，让出记忆页：那段已经填进一条新便签，确认后点「保存」。
  const remember = (node: NoteNode): void => {
    if (requestMemoryDraft(node.text.slice(0, 4000), node.title.slice(0, 24))) {
      onNavigate?.();
      return;
    }
    failNotice(MEMORY_OFF);
  };

  const taskCard = async (node: NoteNode): Promise<void> => {
    const text = `# ${node.title}\n\n来源：${node.path}\n\n${node.text.slice(0, 4000)}`;
    try {
      await navigator.clipboard.writeText(text);
      setNotice('任务卡已复制，粘贴发给主会话即可发布');
    } catch {
      failNotice('没能复制：剪贴板暂时用不了。点标题打开后再复制');
    }
  };

  const showNote = async (id: string, from: string | null): Promise<void> => {
    const node = nodes.find((item) => item.id === id);
    if (node === undefined) return;
    setTrail((current) => (from === null ? current : [...current, from]));
    setOpenId(id);
    setRelated(null);
    setRelatedError('');
    try {
      const found = await knowledgeRecommendCommand({
        directory,
        path: node.path,
        limit: RELATED_LIMIT,
      });
      // 等的时候又点开了别的：晚回的这份不串到那一篇下面。
      if (stillShowing(id, openRef.current)) setRelated(found);
    } catch (error: unknown) {
      if (!stillShowing(id, openRef.current)) return;
      setRelatedError(
        knowledgeFailure(
          '没能找出相关笔记',
          error,
          '资料可能还没扫过：先点「刷新资料」，再点开这篇试试',
        ),
      );
    }
  };

  const goBack = (): void => {
    const previous = trail.at(-1);
    if (previous === undefined) {
      setOpenId(null);
      return;
    }
    setTrail(trail.slice(0, -1));
    void showNote(previous, null);
  };

  const closeNote = (): void => {
    setOpenId(null);
    setTrail([]);
  };

  const openNode = openId === null ? undefined : nodes.find((node) => node.id === openId);

  const notesEmptyText =
    directory === ''
      ? '先在上面选一个放资料的文件夹'
      : !notesScanned
        ? loading
          ? '正在读这个文件夹里的资料…'
          : '点「刷新资料」把这个文件夹读进来'
        : nodes.length === 0
          ? '这个文件夹里还没有 Markdown 笔记（.md 文件）。放进去后点「刷新资料」，或点上面的「换一个文件夹」'
          : `没找到含「${query.trim()}」的资料，换个词，或清空搜索框看全部`;
  const imagesEmptyText =
    directory === ''
      ? '先在上面选一个放资料的文件夹'
      : !imagesSearched
        ? '点「搜索图片」列出这个文件夹里的图片和设计稿'
        : imagesFiltered
          ? '没找到符合条件的图片，换个关键词、颜色或风格再试'
          : '这个文件夹里还没有图片或设计稿。放进去后再点「搜索图片」，或点上面的「换一个文件夹」';
  const summaryText = notesSummary({
    directory,
    scanned: notesScanned,
    notes: nodes.length,
    links: links.length,
  });
  const visibleNodes = nodes.filter((node) => {
    const needle = query.trim().toLocaleLowerCase();
    return needle === '' || `${node.title}\n${node.text}`.toLocaleLowerCase().includes(needle);
  });

  return (
    <section className="knowledge-center" data-testid="knowledge-center">
      <div className="knowledge-directory">
        <div className="knowledge-directory-row">
          <span className="knowledge-directory-label">资料文件夹</span>
          {/* 只显示文件夹名，整条路径悬停看；换文件夹走系统选择窗口，不让人手敲路径。 */}
          <span className="knowledge-directory-name" title={directory} data-path={directory}>
            {directory === '' ? '还没选文件夹' : folderName(directory)}
          </span>
          <button
            type="button"
            className="ctl"
            disabled={loading}
            onClick={() => void pickDirectory()}
          >
            {directory === '' ? '选择文件夹' : '换一个文件夹'}
          </button>
        </div>
      </div>
      <div className="knowledge-tabs" role="tablist" aria-label="资料库功能">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'notes'}
          onClick={() => setTab('notes')}
        >
          全部资料
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'ask'}
          onClick={() => setTab('ask')}
        >
          问答
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'images'}
          onClick={() => setTab('images')}
        >
          图片搜索
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'settings'}
          data-testid="knowledge-settings-tab"
          onClick={() => setTab('settings')}
        >
          设置
        </button>
      </div>
      {tab === 'notes' ? (
        <>
          <div className="knowledge-actions">
            <input
              className="settings-control"
              aria-label="搜索资料的标题或正文"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜标题或正文"
            />
            <button
              className="ctl"
              type="button"
              disabled={loading || directory === ''}
              onClick={() => void scanNotes()}
            >
              {loading ? '正在读资料…' : '刷新资料'}
            </button>
          </div>
          {summaryText === '' ? null : <p className="knowledge-hint">{summaryText}</p>}
          {openNode !== undefined ? (
            <article className="knowledge-detail" aria-label={openNode.title}>
              <div className="knowledge-detail-head">
                <button type="button" className="link-btn" onClick={goBack}>
                  {trail.length > 0 ? '返回上一篇' : '返回列表'}
                </button>
                {trail.length > 0 ? (
                  <button type="button" className="link-btn" onClick={closeNote}>
                    返回列表
                  </button>
                ) : null}
              </div>
              <h3>{openNode.title}</h3>
              <p className="knowledge-hint" title={openNode.path}>
                {insideFolder(directory, openNode.path)}
              </p>
              <ClippedText key={openNode.id} text={excerptOf(openNode)} limit={300} />
              <div className="knowledge-actions">
                <button
                  className="ctl"
                  type="button"
                  onClick={() =>
                    void runFileAction(openNode.path, 'open', '已打开「' + openNode.title + '」')
                  }
                >
                  打开原文
                </button>
                <button
                  className="ctl"
                  type="button"
                  onClick={() => void runFileAction(openNode.path, 'reveal', '已在文件夹中显示')}
                >
                  在文件夹中显示
                </button>
                <button className="ctl" type="button" onClick={() => remember(openNode)}>
                  存进记忆
                </button>
                <button className="ctl" type="button" onClick={() => void taskCard(openNode)}>
                  复制为任务
                </button>
              </div>
              <h4>相关笔记</h4>
              {relatedError !== '' ? (
                <p className="knowledge-hint" role="alert">
                  {relatedError}
                </p>
              ) : related === null ? (
                <p className="knowledge-hint">正在找相关的笔记…</p>
              ) : related.length === 0 ? (
                <p className="knowledge-hint">
                  没找到相关的笔记：和别的笔记之间没有链接，也没有共同的关键词。
                </p>
              ) : (
                <ul className="knowledge-related">
                  {related.map((item) => {
                    const target = nodes.find((node) => node.path === item.path);
                    return (
                      <li key={item.path}>
                        {target === undefined ? (
                          <strong>{item.title}</strong>
                        ) : (
                          <button
                            type="button"
                            className="link-btn"
                            onClick={() => void showNote(target.id, openNode.id)}
                          >
                            {item.title}
                          </button>
                        )}
                        <span>{item.reasons.join('；')}</span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </article>
          ) : null}
          <div className="knowledge-nodes" hidden={openNode !== undefined}>
            {visibleNodes.length === 0 ? <p className="knowledge-empty">{notesEmptyText}</p> : null}
            {visibleNodes.map((node, index) => {
              const backlinks = links.filter((link) => link.target === node.id).length;
              const titleId = `${cardId}-note-${index}`;
              return (
                <article key={node.id} className="knowledge-node" aria-labelledby={titleId}>
                  <h3 id={titleId}>
                    <button
                      type="button"
                      className="link-btn"
                      onClick={() => void showNote(node.id, null)}
                    >
                      {node.title}
                    </button>
                  </h3>
                  {/* 卡片只露正文句子、不挂「展开全文」：看全文点标题。 */}
                  <p className="knowledge-excerpt">{cardExcerpt(node.text, node.title)}</p>
                  <p title={node.path}>{insideFolder(directory, node.path)}</p>
                  <span className="knowledge-node-stats">
                    链接了 {node.links.length} 处 · 被链接 {backlinks} 处
                  </span>
                  {/* 存进记忆、复制为任务：悬停或键盘移进这张卡才出现，几百张卡不各挂两个按钮。 */}
                  <div className="knowledge-actions knowledge-node-actions">
                    <button
                      className="ctl"
                      type="button"
                      aria-describedby={titleId}
                      onClick={() => remember(node)}
                    >
                      存进记忆
                    </button>
                    <button
                      className="ctl"
                      type="button"
                      aria-describedby={titleId}
                      onClick={() => void taskCard(node)}
                    >
                      复制为任务
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </>
      ) : tab === 'settings' ? (
        <section className="knowledge-settings" aria-label="资料库的设置">
          <PluginSettings />
        </section>
      ) : tab === 'ask' ? (
        <KnowledgeAsk
          directory={directory}
          onFileAction={runFileAction}
          {...(onNavigate === undefined ? {} : { onNavigate })}
          onRescan={() => setTab('notes')}
          onChangeFolder={() => void pickDirectory()}
        />
      ) : (
        <>
          <div className="knowledge-actions">
            <input
              className="settings-control"
              aria-label="搜索图片的文件名或关键词"
              value={imageQuery}
              onChange={(event) => setImageQuery(event.target.value)}
              placeholder="文件名或关键词"
            />
            <select
              className="settings-control"
              aria-label="按颜色筛选"
              value={color}
              onChange={(event) => setColor(event.target.value)}
            >
              <option value="">全部颜色</option>
              {COLORS.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </select>
            <select
              className="settings-control"
              aria-label="按风格筛选"
              value={style}
              onChange={(event) => setStyle(event.target.value)}
            >
              <option value="">全部风格</option>
              {STYLES.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
            <button
              className="ctl"
              type="button"
              disabled={loading || directory === ''}
              onClick={() => void scanImages()}
            >
              {loading ? '正在搜索…' : '搜索图片'}
            </button>
          </div>
          <p className="knowledge-hint">
            图片的颜色和风格自动识别；SVG、PDF 和设计稿只按文件名或所在文件夹找；
            只读你选定的文件夹，不会上传。
          </p>
          <div className="knowledge-images">
            {images.length === 0 ? <p className="knowledge-empty">{imagesEmptyText}</p> : null}
            {images.map((image, index) => {
              const nameId = `${cardId}-image-${index}`;
              return (
                <article key={image.path} className="knowledge-image" aria-labelledby={nameId}>
                  <div
                    className="knowledge-thumb"
                    draggable
                    title="拖出去直接用"
                    onDragStart={(event) => {
                      event.preventDefault();
                      void runFileAction(image.path, 'drag', `已开始拖出「${image.name}」`);
                    }}
                  >
                    {image.thumbnail !== '' ? (
                      <img src={image.thumbnail} alt={image.name} />
                    ) : (
                      <span className="knowledge-thumb-icon">{extensionLabel(image.name)}</span>
                    )}
                  </div>
                  <strong id={nameId}>{image.name}</strong>
                  <span>{imageMeta(image)}</span>
                  <small title={image.path}>{insideFolder(directory, image.path)}</small>
                  <div className="knowledge-actions">
                    <button
                      className="ctl"
                      type="button"
                      aria-describedby={nameId}
                      onClick={() =>
                        void runFileAction(image.path, 'open', `已打开「${image.name}」`)
                      }
                    >
                      打开
                    </button>
                    <button
                      className="ctl"
                      type="button"
                      aria-describedby={nameId}
                      onClick={() => void runFileAction(image.path, 'reveal', '已在文件夹中显示')}
                    >
                      在文件夹中显示
                    </button>
                    <button
                      className="ctl"
                      type="button"
                      aria-describedby={nameId}
                      onClick={() => void runFileAction(image.path, 'copyPath', '位置已复制')}
                    >
                      复制位置
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </>
      )}
      {notice.text !== '' ? (
        <p
          className={notice.error ? 'knowledge-notice knowledge-notice-error' : 'knowledge-notice'}
          role={notice.error ? 'alert' : 'status'}
        >
          {notice.text}
          {notice.text === MEMORY_OFF ? (
            <>
              {' '}
              <button
                className="link-btn"
                type="button"
                onClick={() => {
                  onNavigate?.();
                  openPluginCenter();
                }}
              >
                去插件中心
              </button>
            </>
          ) : null}
        </p>
      ) : null}
    </section>
  );
}
