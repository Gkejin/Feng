/**
 * 画布整页：左边是画布清单和「新建画布」，右边是当前画布。
 * 改动停 0.8 秒自动保存，切走、关页时把没存的立刻存掉；右上角一直写着存没存上。
 */
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  addEdge,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Connection,
  type Edge,
  type XYPosition,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Icon, useHost, useService, WORKSPACE, type PluginHost } from '@host';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type DragEvent,
  type FormEvent,
} from 'react';
import {
  ask,
  assetPathOf,
  canvasOf,
  CONFLICT_TEXT,
  summariesOf,
  type CanvasSummary,
  type StoredCanvas,
  type StoredNode,
} from './api';
import { CanvasScopeContext, readAsset } from './assets';
import { listedVersionOf, replyVersionOf, saveFieldsOf } from './save-version';
import { ExportDialog, type ExportOutcome } from './ExportDialog';
import { ExportedLine } from './ExportedLine';
import { sendBackDraft } from './send-back';
import { IMAGE_NODE_WIDTH, ImageNode, type ImageFlowNode } from './ImageNode';
import {
  base64Of,
  dragKindOf,
  isEditable,
  placedNote,
  skippedOf,
  type DragKind,
  type SkippedFile,
} from './paste';
import {
  finishPlace,
  pendingPlace,
  placeTarget,
  readLastOpened,
  subscribePlace,
  UNTITLED_CANVAS,
  writeLastOpened,
  type PlaceRequest,
} from './place-request';
import { TEXT_NODE_SIZE, TextNode, type TextFlowNode } from './TextNode';
import { cancelsOnKey } from './name-keys';
import { IMPORT_SWITCH_NOTE, switchBlocked } from './switch-lock';
import { listErrorOf, reasonOf, type ListError } from './list-error';

const NODE_TYPES = { text: TextNode, image: ImageNode };
const SAVE_DELAY_MS = 800;
/** 一次放进多张图时，后一张往右下错开这么多，免得叠成一摞。 */
const STAGGER = 32;
// 一次放多张时排成网格：最多 4 列，图与图之间留 24 的缝。
const GRID_COLUMNS = 4;
const GRID_GAP = 24;

type FlowNode = TextFlowNode | ImageFlowNode;
type SaveState = { kind: 'saved' } | { kind: 'saving' } | { kind: 'failed'; error: string };

function toFlowNodes(canvas: StoredCanvas): FlowNode[] {
  return canvas.nodes.map((node): FlowNode => {
    if (node.type === 'image') {
      return {
        id: node.id,
        type: 'image',
        position: node.position,
        width: node.data.width ?? IMAGE_NODE_WIDTH,
        height: node.data.height ?? IMAGE_NODE_WIDTH,
        data: {
          src: node.data.src,
          ...(node.data.crop === undefined ? {} : { crop: node.data.crop }),
        },
      };
    }
    return {
      id: node.id,
      type: 'text',
      position: node.position,
      width: node.data.width ?? TEXT_NODE_SIZE.width,
      height: node.data.height ?? TEXT_NODE_SIZE.height,
      data: { text: node.data.text },
    };
  });
}

function toStored(nodes: readonly FlowNode[], edges: readonly Edge[]): StoredCanvas {
  return {
    nodes: nodes.map((node): StoredNode => {
      const position = {
        x: Math.round(node.position.x),
        y: Math.round(node.position.y),
      };
      const fallback = node.type === 'image' ? IMAGE_NODE_WIDTH : TEXT_NODE_SIZE.width;
      const box = {
        width: Math.round(node.measured?.width ?? node.width ?? fallback),
        height: Math.round(node.measured?.height ?? node.height ?? fallback),
      };
      if (node.type === 'image') {
        const { src, crop } = node.data;
        return {
          id: node.id,
          type: 'image',
          position,
          data: { src, ...(crop === undefined ? {} : { crop }), ...box },
        };
      }
      return {
        id: node.id,
        type: 'text',
        position,
        data: { text: node.data.text, ...box },
      };
    }),
    edges: edges.map((edge) => ({
      id: edge.id,
      source: edge.source,
      target: edge.target,
    })),
  };
}

/** 后端 canvas.import 回来的每张图：素材相对路径，读得到宽高就带上。 */
function importedOf(value: unknown): { src: string; width?: number; height?: number }[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown) => {
    if (typeof item !== 'object' || item === null) return [];
    const record = item as Record<string, unknown>;
    const src = assetPathOf(record['relative']);
    if (src === undefined) return [];
    const width = typeof record['width'] === 'number' ? record['width'] : undefined;
    const height = typeof record['height'] === 'number' ? record['height'] : undefined;
    return [
      {
        src,
        ...(width === undefined ? {} : { width }),
        ...(height === undefined ? {} : { height }),
      },
    ];
  });
}

// 拖进来时盖层那句话：是图片才说「放进画布」，不是图片当场说清，不等松手再翻脸。
const DROP_HINTS: Readonly<Record<Exclude<DragKind, null>, string>> = {
  image: '松开鼠标，把图片放在这里',
  file: '这里只能放图片',
  web: '网页里的图片拖不进来，右键「复制图片」再按 Ctrl+V',
};

function newId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function CanvasPage() {
  const host = useHost();
  const place = useSyncExternalStore(subscribePlace, pendingPlace, pendingPlace);
  const [canvases, setCanvases] = useState<CanvasSummary[] | null>(null);
  const [listError, setListError] = useState<ListError | null>(null);
  const [current, setCurrent] = useState('');
  const [creating, setCreating] = useState(false);
  // 画板正在导入图片：换画布的入口灰掉，导完或没成再放开。
  const [importing, setImporting] = useState(false);

  const refresh = useCallback(async (): Promise<CanvasSummary[]> => {
    const reply = await ask(host, 'canvas.list');
    if (!reply.ok) {
      setListError(listErrorOf(reply.error));
      setCanvases([]);
      return [];
    }
    const list = summariesOf(reply.fields['canvases']);
    setListError(null);
    setCanvases(list);
    return list;
  }, [host]);

  useEffect(() => {
    void refresh().then((list) => {
      const last = readLastOpened();
      setCurrent((name) =>
        name === ''
          ? placeTarget(
              list.map((item) => item.name),
              last,
            )
          : name,
      );
    });
  }, [refresh]);

  useEffect(() => {
    if (current !== '') writeLastOpened(current);
  }, [current]);

  // 对话里「放进画布」：落到最近打开的那张；清单空了先建一张「未命名画布」。导入中先不换，导完再放。
  const placing = useRef(0);
  useEffect(() => {
    if (place === null || canvases === null || importing || placing.current === place.seq) return;
    placing.current = place.seq;
    const names = canvases.map((item) => item.name);
    const target =
      current !== '' && names.includes(current) ? current : placeTarget(names, readLastOpened());
    if (target !== '') {
      setCurrent(target);
      return;
    }
    void ask(host, 'canvas.create', { name: UNTITLED_CANVAS }).then((reply) => {
      if (!reply.ok) {
        setListError({ text: `没能新建画布来放图：${reasonOf(reply.error)}`, detail: reply.error });
        finishPlace(place);
        return;
      }
      setCurrent(UNTITLED_CANVAS);
      void refresh();
    });
  }, [place, canvases, importing, current, host, refresh]);

  const created = useCallback(
    (name: string) => {
      setCreating(false);
      // 起名时那边开始导入了：新画布照样建好、进清单，导完再点过去。
      if (!switchBlocked(name, current, importing)) setCurrent(name);
      void refresh();
    },
    [refresh, current, importing],
  );

  const empty = canvases !== null && canvases.length === 0;
  // 还没有画布、左栏没东西可放时收起左栏，空状态在整页居中；点「新建画布」起名时左栏再展开。
  const bare = empty && !creating && !importing && listError === null;

  return (
    <div className={bare ? 'cv-page is-bare' : 'cv-page'}>
      <nav className="cv-list" aria-label="画布清单">
        {/* 一屏一个主动作：还没有画布时只留中间空状态的「新建画布」，有了画布左栏顶上才出。 */}
        {creating ? (
          <NewCanvasForm host={host} onDone={created} onCancel={() => setCreating(false)} />
        ) : empty ? null : (
          <button
            type="button"
            className="btn cv-new"
            disabled={importing}
            title={importing ? IMPORT_SWITCH_NOTE : undefined}
            onClick={() => setCreating(true)}
          >
            <Icon name="plus" />
            新建画布
          </button>
        )}
        {importing ? (
          <p className="cv-hint" role="status">
            {IMPORT_SWITCH_NOTE}
          </p>
        ) : null}
        {listError === null ? null : (
          <div className="cv-error" role="alert">
            <p>{listError.text}</p>
            <details className="cv-error-detail">
              <summary>详情</summary>
              <code>{listError.detail}</code>
            </details>
          </div>
        )}
        <ul className="cv-list-items">
          {(canvases ?? []).map((item) => (
            <li key={item.name}>
              <button
                type="button"
                className="cv-list-item"
                aria-current={item.name === current ? 'page' : undefined}
                disabled={switchBlocked(item.name, current, importing)}
                title={
                  switchBlocked(item.name, current, importing) ? IMPORT_SWITCH_NOTE : undefined
                }
                onClick={() => setCurrent(item.name)}
              >
                {item.name}
              </button>
            </li>
          ))}
        </ul>
      </nav>
      <div className="cv-stage">
        {current !== '' ? (
          <ReactFlowProvider key={current}>
            <Board
              host={host}
              name={current}
              place={place}
              onSaved={() => void refresh()}
              onImportingChange={setImporting}
            />
          </ReactFlowProvider>
        ) : empty && !creating ? (
          <div className="cv-empty">
            <p>还没有画布，新建一个就会自动建好文件夹</p>
            <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}>
              新建画布
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function NewCanvasForm({
  host,
  onDone,
  onCancel,
}: {
  readonly host: PluginHost;
  readonly onDone: (name: string) => void;
  readonly onCancel: () => void;
}) {
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const trimmed = name.trim();
    if (trimmed === '' || busy) return;
    setBusy(true);
    const reply = await ask(host, 'canvas.create', { name: trimmed });
    setBusy(false);
    if (reply.ok) onDone(trimmed);
    else setError(reply.error);
  };

  return (
    <form className="cv-new-form" onSubmit={(event) => void submit(event)}>
      <input
        className="cv-input"
        value={name}
        placeholder="画布名字"
        aria-label="新画布的名字"
        aria-invalid={error === '' ? undefined : true}
        // 点了「新建画布」就是要马上起名，焦点直接落进来。
        autoFocus
        onChange={(event) => {
          setName(event.target.value);
          setError('');
        }}
        onKeyDown={(event) => {
          // 输入法拼字时的 Esc 是取消拼字，不收起起名框。
          if (cancelsOnKey(event.key, event.nativeEvent.isComposing)) onCancel();
        }}
      />
      {error === '' ? null : (
        <p className="cv-error" role="alert">
          {error}
        </p>
      )}
      <div className="cv-new-actions">
        <button type="submit" className="btn btn-primary" disabled={busy || name.trim() === ''}>
          {busy ? '正在新建…' : '新建'}
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          取消
        </button>
      </div>
    </form>
  );
}

function Board({
  host,
  name,
  place,
  onSaved,
  onImportingChange,
}: {
  readonly host: PluginHost;
  readonly name: string;
  /** 对话里「放进画布」等着放的那张图；读好画布后放到视野正中。 */
  readonly place: PlaceRequest | null;
  readonly onSaved: () => void;
  /** 导入图片开始、结束时告诉画布页，好让它把换画布的入口灰掉。 */
  readonly onImportingChange: (importing: boolean) => void;
}) {
  const flow = useReactFlow<FlowNode>();
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [loadError, setLoadError] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [save, setSave] = useState<SaveState>({ kind: 'saved' });
  // 工具条下面那一行提示：放图、导出的结果、存盘撞上别处改过；warn 是有几张没成或没存上。
  const [note, setNote] = useState<ExportOutcome | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  // 读到或存好这张画布时它的 updatedAt：存盘带上，别处先存过后端回冲突，不悄悄盖掉。不知道时是 null，照旧整份存。
  const base = useRef<number | null>(null);
  // 正在存的那一次：下一次等它存完、拿到新基线再发，免得自己连着两次存撞成冲突。
  const inflight = useRef<Promise<void>>(Promise.resolve());
  // 换成最新画布那一下不算用户改动，不排保存。
  const skipSave = useRef(false);
  // 最近一次没存的内容；切走、关页时靠它补存。
  const pending = useRef<StoredCanvas | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 上层每次重画都给一个新的 onSaved；放进 ref，免得保存函数跟着换、卸载补存被误触发。
  const savedRef = useRef(onSaved);
  useEffect(() => {
    savedRef.current = onSaved;
  }, [onSaved]);

  /**
   * 读磁盘上最新的这张画布和它的版本：先查清单拿 updatedAt 再读内容。
   * 两步之间别处又存过，基线只会比内容旧，下次存盘回冲突再换一次，不会悄悄盖掉别处的改动。
   */
  const readLatest = useCallback(async (): Promise<
    { ok: true; canvas: StoredCanvas; version: number | null } | { ok: false; error: string }
  > => {
    const listed = await ask(host, 'canvas.list');
    const version = listed.ok
      ? listedVersionOf(summariesOf(listed.fields['canvases']), name)
      : null;
    const reply = await ask(host, 'canvas.load', { name });
    if (!reply.ok) return { ok: false, error: reply.error };
    return {
      ok: true,
      canvas: canvasOf(reply.fields['canvas']),
      version: replyVersionOf(reply.fields) ?? version,
    };
  }, [host, name]);

  useEffect(() => {
    let alive = true;
    base.current = null;
    void readLatest().then((latest) => {
      if (!alive) return;
      if (!latest.ok) {
        setLoadError(latest.error);
        return;
      }
      const { canvas } = latest;
      base.current = latest.version;
      setNodes(toFlowNodes(canvas));
      setEdges(canvas.edges.map((edge) => ({ ...edge })));
      setLoaded(true);
      // fitView 属性只在第一次挂上时算，那时画布还没读回来；读完再对准一次。
      if (canvas.nodes.length > 0) {
        requestAnimationFrame(() => void flow.fitView({ padding: 0.2, maxZoom: 1 }));
      }
    });
    return () => {
      alive = false;
    };
  }, [readLatest, setNodes, setEdges, flow]);

  /** 存盘撞上别处先存过：丢掉没存上的几步，换成磁盘上最新的，提示条说一句。 */
  const takeLatest = useCallback(
    async (fallback: Record<string, unknown>): Promise<void> => {
      pending.current = null;
      if (timer.current !== null) clearTimeout(timer.current);
      const latest = await readLatest();
      const canvas = latest.ok ? latest.canvas : canvasOf(fallback['canvas']);
      base.current = latest.ok ? latest.version : null;
      skipSave.current = true;
      setNodes(toFlowNodes(canvas));
      setEdges(canvas.edges.map((edge) => ({ ...edge })));
      setSave({ kind: 'saved' });
      setNote({ text: CONFLICT_TEXT, tone: 'warn' });
      savedRef.current();
    },
    [readLatest, setNodes, setEdges],
  );

  const flush = useCallback((): Promise<void> => {
    const run = async (): Promise<void> => {
      const canvas = pending.current;
      if (canvas === null) return;
      pending.current = null;
      setSave({ kind: 'saving' });
      const reply = await ask(host, 'canvas.save', saveFieldsOf(name, canvas, base.current));
      if (reply.ok) {
        base.current = replyVersionOf(reply.fields) ?? base.current;
        setSave({ kind: 'saved' });
        savedRef.current();
      } else if (reply.conflict !== undefined) {
        await takeLatest(reply.conflict.fields);
      } else {
        // 没存上的留着，下一次改动或切走时再试。
        pending.current = pending.current ?? canvas;
        setSave({ kind: 'failed', error: reply.error });
      }
    };
    const next = inflight.current.then(run);
    inflight.current = next;
    return next;
  }, [host, name, takeLatest]);

  // 加载完以后每次改动都排一次保存；连续改只存最后一次。
  const firstRender = useRef(true);
  useEffect(() => {
    if (!loaded) return;
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    if (skipSave.current) {
      skipSave.current = false;
      return;
    }
    pending.current = toStored(nodes, edges);
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), SAVE_DELAY_MS);
  }, [nodes, edges, loaded, flush]);

  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
      void flush();
    },
    [flush],
  );

  const onConnect = useCallback(
    (connection: Connection) => {
      setEdges((list) => addEdge({ ...connection, id: newId('e') }, list));
    },
    [setEdges],
  );

  const viewCenter = useCallback((): { x: number; y: number } => {
    const rect = stage.current?.getBoundingClientRect();
    return rect === undefined
      ? { x: 0, y: 0 }
      : flow.screenToFlowPosition({
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
        });
  }, [flow]);

  const [importing, setImporting] = useState(false);
  useEffect(() => {
    onImportingChange(importing);
  }, [importing, onImportingChange]);
  const setImportNote = useCallback(
    (text: string) => setNote(text === '' ? null : { text, tone: 'warn' }),
    [],
  );
  // 放好的提示 4 秒后自己收；没放进来的警告、带按钮的导出结果留着，等人点 × 或下一次放图。
  useEffect(() => {
    if (note?.tone !== 'ok' || note.exported !== undefined) return undefined;
    const timer = window.setTimeout(() => setNote(null), 4000);
    return () => window.clearTimeout(timer);
  }, [note]);

  // 鼠标最后停在画布上的位置：Ctrl+V 贴到鼠标那儿，鼠标不在画布上才贴到视野正中。
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const anchor = useCallback(
    (): XYPosition =>
      pointer.current === null ? viewCenter() : flow.screenToFlowPosition(pointer.current),
    [flow, viewCenter],
  );

  /**
   * 放好的图摆上画布：以 at 为中心排成最多 4 列的网格，图与图留一格缝，一批全选中，
   * 顺手就能整批挪走或删掉；落点正好压着已有的东西就往右下错开，不把旧图盖住。
   */
  const placeImages = useCallback(
    (files: readonly { src: string; width?: number; height?: number }[], at: XYPosition) => {
      if (files.length === 0) return;
      const sized = files.map((file) => ({
        src: file.src,
        height:
          file.width !== undefined && file.height !== undefined && file.width > 0
            ? Math.round((IMAGE_NODE_WIDTH * file.height) / file.width)
            : IMAGE_NODE_WIDTH,
      }));
      const columns = Math.min(GRID_COLUMNS, sized.length);
      const rows: number[] = [];
      sized.forEach((file, index) => {
        const row = Math.floor(index / columns);
        rows[row] = Math.max(rows[row] ?? 0, file.height);
      });
      const width = columns * IMAGE_NODE_WIDTH + (columns - 1) * GRID_GAP;
      const height = rows.reduce((sum, row) => sum + row, 0) + (rows.length - 1) * GRID_GAP;
      setNodes((list) => {
        let left = at.x - width / 2;
        let top = at.y - height / 2;
        const taken = (x: number, y: number) =>
          list.some(
            (node) => Math.abs(node.position.x - x) < 8 && Math.abs(node.position.y - y) < 8,
          );
        while (taken(left, top)) {
          left += STAGGER;
          top += STAGGER;
        }
        const added: ImageFlowNode[] = sized.map((file, index) => {
          const row = Math.floor(index / columns);
          const above = rows.slice(0, row).reduce((sum, h) => sum + h + GRID_GAP, 0);
          return {
            id: newId('image'),
            type: 'image',
            position: {
              x: left + (index % columns) * (IMAGE_NODE_WIDTH + GRID_GAP),
              y: top + above,
            },
            width: IMAGE_NODE_WIDTH,
            height: file.height,
            data: { src: file.src },
            selected: true,
          };
        });
        return [...list.map((item) => ({ ...item, selected: false })), ...added];
      });
    },
    [setNodes],
  );

  const addImages = useCallback(async () => {
    setImporting(true);
    setImportNote('');
    const reply = await ask(host, 'canvas.import', { name });
    setImporting(false);
    if (!reply.ok) {
      setImportNote(reply.error);
      return;
    }
    if (reply.fields['canceled'] === true) return;
    const files = importedOf(reply.fields['files']);
    setNote(placedNote(files.length, skippedOf(reply.fields['skipped'])));
    placeImages(files, viewCenter());
  }, [host, name, setImportNote, placeImages, viewCenter]);

  // 粘贴、拖入：图片字节经外壳直接落进素材文件夹，不走 64 KB 上限的命令通道。
  const busy = useRef(false);
  const addFiles = useCallback(
    async (picked: readonly File[], at: XYPosition) => {
      if (busy.current) {
        setImportNote('上一批图片还在放，稍等一下再放');
        return;
      }
      const put = host.backend.putCanvasAsset;
      const images = picked.filter((file) => file.type.startsWith('image/'));
      const notImages: SkippedFile[] = picked
        .filter((file) => !file.type.startsWith('image/'))
        .map((file) => ({ name: file.name, reason: '不是图片，画布只能放图片' }));
      if (images.length === 0) {
        setNote(placedNote(0, notImages));
        return;
      }
      if (put === undefined) {
        setImportNote('这一版风还不能粘贴或拖入图片，请点「图片」选择');
        return;
      }
      busy.current = true;
      setImporting(true);
      setImportNote('');
      try {
        const payload = await Promise.all(
          images.map(async (file, index) => ({
            fileName: file.name === '' ? `粘贴-${Date.now().toString(36)}-${index}.png` : file.name,
            base64: await base64Of(file),
          })),
        );
        const reply = await put({ canvas: name, files: payload });
        // 新外壳回 {files, skipped}，逐张说原因；旧外壳只回放好的那组
        const record =
          typeof reply === 'object' && reply !== null && !Array.isArray(reply)
            ? (reply as Record<string, unknown>)
            : { files: reply };
        if (typeof record['error'] === 'string') {
          setImportNote(record['error']);
          return;
        }
        const files = importedOf(record['files']);
        const skipped = [...notImages, ...skippedOf(record['skipped'])];
        const missing = images.length - files.length - skippedOf(record['skipped']).length;
        for (let i = 0; i < missing; i += 1) skipped.push({ name: '', reason: '没放进来' });
        setNote(placedNote(files.length, skipped));
        placeImages(files, at);
      } catch {
        setImportNote('图片没放进来，再试一次；还是不行就点「图片」选择');
      } finally {
        busy.current = false;
        setImporting(false);
      }
    },
    [host, name, setImportNote, placeImages],
  );

  // 对话里「放进画布」：外壳照导入规矩按路径拷进素材，摆在视野正中，页顶说放进了哪张。
  const placed = useRef(0);
  useEffect(() => {
    if (place === null || !loaded || placed.current === place.seq || busy.current) return;
    placed.current = place.seq;
    const put = host.backend.putCanvasAsset;
    if (put === undefined) {
      setImportNote('这一版风还不能从对话放图进画布，请点「图片」选择');
      finishPlace(place);
      return;
    }
    busy.current = true;
    setImporting(true);
    setImportNote('');
    // files 留空，paths 给外壳：类型上没列 paths，外壳和预加载都收（见 apps/shell/src/canvas-import.ts）。
    const payload = { canvas: name, files: [], paths: [place.path] } as Parameters<typeof put>[0];
    void put(payload)
      .then((reply) => {
        const record =
          typeof reply === 'object' && reply !== null && !Array.isArray(reply)
            ? (reply as Record<string, unknown>)
            : { files: reply };
        if (typeof record['error'] === 'string') {
          setImportNote(record['error']);
          return;
        }
        const files = importedOf(record['files']);
        const skipped = skippedOf(record['skipped']);
        if (files.length === 0) {
          setNote(placedNote(0, skipped) ?? { text: '图片没放进来，再试一次', tone: 'warn' });
          return;
        }
        placeImages(files, viewCenter());
        setNote({ text: `已放进「${name}」`, tone: 'ok' });
      })
      .catch(() => setImportNote('图片没放进来，再试一次；还是不行就点「图片」选择'))
      .finally(() => {
        busy.current = false;
        setImporting(false);
        finishPlace(place);
      });
  }, [place, loaded, host, name, setImportNote, placeImages, viewCenter]);

  const addText = useCallback(
    (text = '', at?: XYPosition) => {
      const center = at ?? viewCenter();
      const node: TextFlowNode = {
        id: newId('text'),
        type: 'text',
        position: {
          x: center.x - TEXT_NODE_SIZE.width / 2,
          y: center.y - TEXT_NODE_SIZE.height / 2,
        },
        width: TEXT_NODE_SIZE.width,
        height: TEXT_NODE_SIZE.height,
        data: { text },
        selected: true,
      };
      setNodes((list) => [...list.map((item) => ({ ...item, selected: false })), node]);
    },
    [setNodes, viewCenter],
  );

  useEffect(() => {
    if (!loaded) return undefined;
    const onPaste = (event: ClipboardEvent) => {
      // 导出、裁剪这类弹窗开着时，粘贴归弹窗，背后的画布不动
      if (document.querySelector('[role="dialog"]') !== null) return;
      const files = Array.from(event.clipboardData?.files ?? []);
      if (files.length > 0) {
        event.preventDefault();
        void addFiles(files, anchor());
        return;
      }
      if (isEditable(event.target)) return;
      const text = event.clipboardData?.getData('text/plain').trim() ?? '';
      if (text === '') return;
      // 在画布空白处贴文字：建一个文字块把字放进去
      event.preventDefault();
      addText(text, anchor());
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, [loaded, addFiles, addText, anchor]);

  const [dragging, setDragging] = useState<DragKind>(null);
  const onDragOver = useCallback((event: DragEvent<HTMLDivElement>) => {
    const kind = dragKindOf(event.dataTransfer);
    if (kind === null) return;
    // 不拦下来，Electron 会把拖进来的文件当成要打开的网页
    event.preventDefault();
    // 不是图片也收下松手，好当场说清为什么放不了；设 none 就收不到松手了
    event.dataTransfer.dropEffect = 'copy';
    setDragging(kind);
  }, []);
  const onDragLeave = useCallback((event: DragEvent<HTMLDivElement>) => {
    const next = event.relatedTarget;
    if (next instanceof Node && event.currentTarget.contains(next)) return;
    setDragging(null);
  }, []);
  const onDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      const kind = dragKindOf(event.dataTransfer);
      if (kind === null) return;
      event.preventDefault();
      setDragging(null);
      if (kind === 'web') {
        setImportNote('网页里的图片拖不进来：在网页上右键「复制图片」，再到画布按 Ctrl+V');
        return;
      }
      const at = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY });
      void addFiles(Array.from(event.dataTransfer.files), at);
    },
    [addFiles, flow, setImportNote],
  );

  const scope = useMemo(() => ({ host, name }), [host, name]);

  // 导出结果「发回群聊」：挂进中栏正在看的那个对话的输入框草稿，只挂不发；回到对话、光标落进输入框。
  const workspace = useService(WORKSPACE);
  const sendBack = useCallback(
    (written: readonly string[]) => {
      const problem = sendBackDraft(workspace, written);
      if (problem !== '') {
        setNote({ text: problem, tone: 'warn' });
        return;
      }
      host.layout.show('center');
      window.requestAnimationFrame(() => {
        document.querySelector<HTMLTextAreaElement>('textarea[aria-label="消息输入框"]')?.focus();
      });
    },
    [workspace, host],
  );
  const [exporting, setExporting] = useState(false);
  const images = nodes.filter((node): node is ImageFlowNode => node.type === 'image');

  if (loadError !== '') {
    return (
      <div className="cv-empty">
        <p>
          「{name}」打不开：{loadError}
        </p>
      </div>
    );
  }

  return (
    <CanvasScopeContext.Provider value={scope}>
      <div
        className="cv-flow"
        ref={stage}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
        onMouseMove={(event) => {
          pointer.current = { x: event.clientX, y: event.clientY };
        }}
        onMouseLeave={() => {
          pointer.current = null;
        }}
      >
        {dragging === null ? null : (
          <div className="cv-drop-hint" data-kind={dragging} aria-hidden="true">
            <span className="cv-drop-hint-text">{DROP_HINTS[dragging]}</span>
          </div>
        )}
        {importing ? (
          <div className="cv-drop-hint" data-kind="busy" role="status">
            <span className="cv-drop-hint-text">正在放入图片…</span>
          </div>
        ) : null}
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={NODE_TYPES}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          deleteKeyCode={['Backspace', 'Delete']}
          minZoom={0.1}
          maxZoom={4}
          aria-label={`画布「${name}」`}
        >
          <Background variant={BackgroundVariant.Dots} gap={24} size={1} />
          <Controls showInteractive={false} />
          {/* 空画布上缩略图只是一块白框，什么也指不了：有了东西再出现 */}
          {nodes.length > 0 ? <MiniMap pannable zoomable /> : null}
          <Panel position="top-left">
            <div className="cv-toolbar" role="toolbar" aria-label="添加到画布">
              <button type="button" className="btn" onClick={() => addText()} disabled={!loaded}>
                <Icon name="pencil" />
                文字
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => void addImages()}
                disabled={!loaded || importing}
              >
                <Icon name="photo" />
                {importing ? '正在放入图片…' : '图片'}
              </button>
              <span className="cv-toolbar-sep" aria-hidden="true" />
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setNote(null);
                  setExporting(true);
                }}
                disabled={!loaded || images.length === 0}
                title={images.length === 0 ? '画布上还没有图片' : undefined}
              >
                <Icon name="export" />
                导出
              </button>
            </div>
            {note === null ? null : (
              <p className="cv-toolbar-note" data-tone={note.tone} role="status">
                {note.exported === undefined ? (
                  <span>{note.text}</span>
                ) : (
                  <ExportedLine
                    exported={note.exported}
                    onSendBack={() => sendBack(note.exported?.written ?? [])}
                  />
                )}
                <button
                  type="button"
                  className="cv-toolbar-note-close"
                  aria-label="关掉这条提示"
                  onClick={() => setNote(null)}
                >
                  <Icon name="x" />
                </button>
              </p>
            )}
          </Panel>
          <Panel position="top-right">
            <SaveStatus state={save} onRetry={() => void flush()} />
          </Panel>
          {loaded && nodes.length === 0 ? (
            <div className="cv-empty-card">
              <p className="cv-empty-title">这张画布还是空的</p>
              <p className="cv-empty-note">
                点下面加文字或图片，也可以把图片拖进来或按 Ctrl+V 粘贴
              </p>
              <div className="cv-empty-actions">
                <button type="button" className="btn btn-primary" onClick={() => addText()}>
                  <Icon name="pencil" />
                  文字
                </button>
                <button type="button" className="btn" onClick={() => void addImages()}>
                  <Icon name="photo" />
                  图片
                </button>
              </div>
            </div>
          ) : null}
        </ReactFlow>
      </div>
      {exporting ? (
        <ExportDialog
          host={host}
          name={name}
          images={images}
          readUrl={(src) => readAsset(scope, src)}
          onClose={(outcome) => {
            setExporting(false);
            if (outcome !== null) setNote(outcome);
          }}
        />
      ) : null}
    </CanvasScopeContext.Provider>
  );
}

function SaveStatus({
  state,
  onRetry,
}: {
  readonly state: SaveState;
  readonly onRetry: () => void;
}) {
  if (state.kind === 'failed') {
    return (
      <div className="cv-save" data-state="failed" role="alert">
        没能保存画布：{state.error}
        <button type="button" className="link-btn" onClick={onRetry}>
          再存一次
        </button>
      </div>
    );
  }
  return (
    <div className="cv-save" data-state={state.kind} aria-live="polite">
      {state.kind === 'saving' ? '正在保存…' : '已自动保存'}
    </div>
  );
}
