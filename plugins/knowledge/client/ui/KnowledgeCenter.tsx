import { useCallback, useEffect, useState } from 'react';
import {
  controlledFileCommand,
  getSettings,
  knowledgeCommand,
  knowledgeRecommendCommand,
  messageOf,
  patchSettings,
  pickFolder,
  requestMemoryDraft,
} from '@host';
import { KnowledgeAsk } from './KnowledgeAsk';
import './knowledge-center.css';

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

/** 摘要：去掉就是标题的那行一级标题，标题不重复显示。 */
function excerptOf(node: NoteNode, limit: number): string {
  const lines = node.text.split(/\r?\n/u);
  const at = lines.findIndex(
    (line) => /^#[ \t]+/u.test(line) && line.replace(/^#[ \t]+|[ \t#]+$/gu, '') === node.title,
  );
  if (at >= 0) lines.splice(at, 1);
  return lines.join('\n').trim().slice(0, limit);
}

/** 受控文件命令里知识库这个来源的名字，和壳里登记的一致。 */
const KNOWLEDGE_FILE_SOURCE = '知识库';

const COLORS = [
  'red',
  'orange',
  'yellow',
  'green',
  'cyan',
  'blue',
  'purple',
  'pink',
  'black',
  'white',
  'gray',
];
const STYLES = ['鲜艳', '柔和', '明亮', '暗色', '黑白'];

const extensionLabel = (name: string): string => {
  const dot = name.lastIndexOf('.');
  const ext = dot === -1 ? '' : name.slice(dot + 1).toUpperCase();
  return ext === '' ? '文件' : ext;
};

const dimensionLabel = (image: ImageRow): string =>
  image.width > 0 && image.height > 0 ? `${image.width} × ${image.height}` : '尺寸未知';

const colorLabel = (value: string): string => (value === '' ? '—' : value);

const styleLabel = (value: string): string => (value === '' ? '—' : value);

/** 路径最后一级的文件夹名；盘符根目录（D:\）原样给。 */
function folderName(path: string): string {
  const parts = path.split(/[\\/]+/).filter((part) => part !== '');
  return parts.length <= 1 ? path : (parts[parts.length - 1] ?? path);
}

/** onNavigate：从资料库跳去别处（比如管家对话）时，由外面关掉资料库。 */
export function KnowledgeCenter({ onNavigate }: { readonly onNavigate?: () => void } = {}) {
  const [directory, setDirectory] = useState('');
  const [tab, setTab] = useState<'notes' | 'ask' | 'images'>('notes');
  const [nodes, setNodes] = useState<readonly NoteNode[]>([]);
  const [links, setLinks] = useState<readonly NoteLink[]>([]);
  const [images, setImages] = useState<readonly ImageRow[]>([]);
  const [query, setQuery] = useState('');
  const [color, setColor] = useState('');
  const [style, setStyle] = useState('');
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState('');
  // 分清「还没读过」和「读了但是空的」，空列表才说得出该怎么办。
  const [notesScanned, setNotesScanned] = useState(false);
  const [imagesSearched, setImagesSearched] = useState(false);
  /** 正在看的那篇；null 是在看全部笔记的列表。 */
  const [openId, setOpenId] = useState<string | null>(null);
  /** 从哪几篇一路点过来的，「返回」按这个往回走。 */
  const [trail, setTrail] = useState<readonly string[]>([]);
  const [related, setRelated] = useState<readonly RelatedNote[] | null>(null);
  const [relatedError, setRelatedError] = useState('');

  useEffect(() => {
    void getSettings()
      .then((view) => {
        const value = view.values['knowledge.directory'];
        if (typeof value === 'string') setDirectory(value);
      })
      .catch((error: unknown) => {
        setNotice(
          `没能读到资料文件夹的设置：${messageOf(error)}。点上面的「选择文件夹」重新选一次`,
        );
      });
  }, []);

  const scanNotes = useCallback(
    async (dir: string = directory): Promise<void> => {
      if (dir === '') return;
      setLoading(true);
      setNotice('');
      try {
        await patchSettings({ 'knowledge.directory': dir });
        const result = (await knowledgeCommand({ op: 'graph', directory: dir })) as {
          nodes: NoteNode[];
          links: NoteLink[];
        };
        setNodes(result.nodes);
        setLinks(result.links);
        setNotesScanned(true);
        // 篇数和连接数上面那行已经写着，这里只说做完了。
        setNotice('资料刷新好了');
      } catch {
        setNotice('没能扫描笔记：资料文件夹读不了。点上面的「换一个文件夹」看看选对没有');
      } finally {
        setLoading(false);
      }
    },
    [directory],
  );

  // 用系统窗口选文件夹，选好就记下来并当场读进来，不用再点一次「刷新资料」。
  const pickDirectory = async (): Promise<void> => {
    let chosen: string;
    try {
      chosen = await pickFolder('选放资料的文件夹');
    } catch (error: unknown) {
      setNotice(`没打开选文件夹的窗口：${messageOf(error)}`);
      return;
    }
    if (chosen === '') return;
    setDirectory(chosen);
    await scanNotes(chosen);
  };

  const scanImages = useCallback(async (): Promise<void> => {
    if (directory === '') return;
    setLoading(true);
    setNotice('');
    try {
      await patchSettings({ 'knowledge.directory': directory });
      const result = (await knowledgeCommand({
        op: 'images',
        directory,
        query,
        color,
        style,
      })) as ImageRow[];
      setImages(result);
      setImagesSearched(true);
      setNotice(`找到 ${result.length} 个图片和设计稿`);
    } catch {
      setNotice('没能找图片：资料文件夹读不了。点上面的「换一个文件夹」看看选对没有');
    } finally {
      setLoading(false);
    }
  }, [directory, query, color, style]);

  const runFileAction = async (id: string, action: FileAction, done: string): Promise<void> => {
    try {
      const result = await controlledFileCommand(KNOWLEDGE_FILE_SOURCE, id, action);
      setNotice(
        result.ok
          ? done
          : `没能${FILE_ACTION_TEXT[action]}：${result.reason ?? '原因不明'}。确认文件还在资料文件夹里，再试一次`,
      );
    } catch {
      setNotice(
        `没能${FILE_ACTION_TEXT[action]}：文件打不开或找不到了。确认它还在资料文件夹里，再试一次`,
      );
    }
  };

  const remember = (node: NoteNode): void => {
    requestMemoryDraft(node.text.slice(0, 4000), node.title.slice(0, 24));
  };

  const taskCard = async (node: NoteNode): Promise<void> => {
    const text = `# ${node.title}\n\n来源：${node.path}\n\n${node.text.slice(0, 4000)}`;
    try {
      await navigator.clipboard.writeText(text);
      setNotice('任务卡已复制，粘贴发给主助手即可发布');
    } catch {
      setNotice('没能复制任务卡：剪贴板暂时用不了。点「打开原文」复制正文，再发给主助手');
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
      setRelated(
        await knowledgeRecommendCommand({
          directory,
          path: node.path,
          limit: RELATED_LIMIT,
        }),
      );
    } catch {
      setRelatedError('没能找出相关笔记：资料可能还没扫过。先点「刷新资料」，再点开这篇试试');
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
        ? '点「刷新资料」把这个文件夹读进来'
        : nodes.length === 0
          ? '这个文件夹里还没有 .md 资料'
          : `没找到含「${query.trim()}」的资料`;
  const imagesEmptyText =
    directory === ''
      ? '先在上面选一个放资料的文件夹'
      : !imagesSearched
        ? '点「搜索图片」列出这个文件夹里的图片和设计稿'
        : '没找到符合条件的图片，换个关键词、颜色或风格再试';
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
      <div className="knowledge-tabs" role="tablist" aria-label="知识工具">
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
      </div>
      {tab === 'notes' ? (
        <>
          <div className="knowledge-actions">
            <input
              className="settings-control"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜标题或正文"
            />
            <button
              className="ctl"
              type="button"
              disabled={loading}
              onClick={() => void scanNotes()}
            >
              {loading ? '扫描中…' : '刷新资料'}
            </button>
          </div>
          <p className="knowledge-hint">
            已读进 {nodes.length} 份资料、{links.length} 处互相引用；目前只读 .md
            文本文件，不会改你的原文件。
          </p>
          {openNode !== undefined ? (
            <article className="knowledge-detail" aria-label={openNode.title}>
              <div className="knowledge-detail-head">
                <button type="button" className="link-btn" onClick={goBack}>
                  {trail.length > 0 ? '返回上一篇' : '返回列表'}
                </button>
                {trail.length > 0 ? (
                  <button type="button" className="link-btn" onClick={closeNote}>
                    回到列表
                  </button>
                ) : null}
              </div>
              <h3>{openNode.title}</h3>
              <p className="knowledge-hint">{openNode.path}</p>
              <p className="knowledge-excerpt">{excerptOf(openNode, 300)}</p>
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
                  记为记忆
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
                  没找到相关的笔记：没有互相链接，也没有少见的共同词。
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
            {visibleNodes.map((node) => {
              const backlinks = links.filter((link) => link.target === node.id).length;
              return (
                <article key={node.id} className="knowledge-node">
                  <h3>
                    <button
                      type="button"
                      className="link-btn"
                      onClick={() => void showNote(node.id, null)}
                    >
                      {node.title}
                    </button>
                  </h3>
                  <p>{excerptOf(node, 120)}</p>
                  <p>{node.path}</p>
                  <span className="knowledge-node-stats">
                    连出 {node.links.length} · 被连 {backlinks}
                  </span>
                  <div className="knowledge-actions">
                    <button className="ctl" type="button" onClick={() => remember(node)}>
                      记为记忆
                    </button>
                    <button className="ctl" type="button" onClick={() => void taskCard(node)}>
                      复制为任务
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </>
      ) : tab === 'ask' ? (
        <KnowledgeAsk
          directory={directory}
          onFileAction={runFileAction}
          {...(onNavigate === undefined ? {} : { onNavigate })}
        />
      ) : (
        <>
          <div className="knowledge-actions">
            <input
              className="settings-control"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="文件名或关键词"
            />
            <select
              className="settings-control"
              value={color}
              onChange={(event) => setColor(event.target.value)}
            >
              <option value="">全部颜色</option>
              {COLORS.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
            <select
              className="settings-control"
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
              disabled={loading}
              onClick={() => void scanImages()}
            >
              {loading ? '搜索中…' : '搜索图片'}
            </button>
          </div>
          <p className="knowledge-hint">
            颜色和风格由图片像素自动分析；svg 和 pdf、设计源文件按文件名或所在文件夹搜索；
            只读取你选定的文件夹，不会上传。
          </p>
          <div className="knowledge-images">
            {images.length === 0 ? <p className="knowledge-empty">{imagesEmptyText}</p> : null}
            {images.map((image) => (
              <article key={image.path} className="knowledge-image">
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
                <strong>{image.name}</strong>
                <span>
                  {image.kind === 'design' ? '设计稿 · ' : ''}
                  {dimensionLabel(image)} · {colorLabel(image.color)} · {styleLabel(image.style)}
                </span>
                <small>{image.path}</small>
                <div className="knowledge-actions">
                  <button
                    className="ctl"
                    type="button"
                    onClick={() =>
                      void runFileAction(image.path, 'open', `已打开「${image.name}」`)
                    }
                  >
                    打开
                  </button>
                  <button
                    className="ctl"
                    type="button"
                    onClick={() => void runFileAction(image.path, 'reveal', '已在文件夹中显示')}
                  >
                    在文件夹中显示
                  </button>
                  <button
                    className="ctl"
                    type="button"
                    onClick={() => void runFileAction(image.path, 'copyPath', '位置已复制')}
                  >
                    复制位置
                  </button>
                </div>
              </article>
            ))}
          </div>
        </>
      )}
      {notice !== '' ? (
        <p className="knowledge-notice" role="status">
          {notice}
        </p>
      ) : null}
    </section>
  );
}
