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
import { Icon, useHost, type PluginHost } from '@host';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
} from 'react';
import {
  ask,
  assetPathOf,
  canvasOf,
  summariesOf,
  type CanvasSummary,
  type StoredCanvas,
  type StoredNode,
} from './api';
import { CanvasScopeContext, readAsset } from './assets';
import { ExportDialog, type ExportOutcome } from './ExportDialog';
import { IMAGE_NODE_WIDTH, ImageNode, type ImageFlowNode } from './ImageNode';
import { TEXT_NODE_SIZE, TextNode, type TextFlowNode } from './TextNode';

const NODE_TYPES = { text: TextNode, image: ImageNode };
const SAVE_DELAY_MS = 800;
/** 一次放进多张图时，后一张往右下错开这么多，免得叠成一摞。 */
const STAGGER = 32;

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

const UNSUPPORTED_NOTE = '暂不支持这种格式，换成 JPG 或 PNG 再放';

/** 放图结果的一行提示：全成是 ok，有没放进来的是 warn。 */
function placedNote(placed: number, failed: number): ExportOutcome | null {
  if (failed > 0) {
    const head = placed > 0 ? `已放入 ${placed} 张图片，另有` : '有';
    return {
      text: `${head} ${failed} 张没放进来（可能格式不支持、超过 50 MB 或超出 20 张）`,
      tone: 'warn',
    };
  }
  return placed > 0 ? { text: `已放入 ${placed} 张图片`, tone: 'ok' } : null;
}

async function base64Of(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  // 分段转，一次塞几十万个参数进 fromCharCode 会爆调用栈
  for (let start = 0; start < bytes.length; start += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  }
  return btoa(binary);
}

/** 焦点在输入框、文字块里时粘贴归它，画布不抢。 */
function isEditable(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target.closest('input, textarea, [contenteditable="true"]') !== null)
  );
}

function newId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function CanvasPage() {
  const host = useHost();
  const [canvases, setCanvases] = useState<CanvasSummary[] | null>(null);
  const [listError, setListError] = useState('');
  const [current, setCurrent] = useState('');
  const [creating, setCreating] = useState(false);

  const refresh = useCallback(async (): Promise<CanvasSummary[]> => {
    const reply = await ask(host, 'canvas.list');
    if (!reply.ok) {
      setListError(`画布清单没读出来（${reply.error}），重启风再试`);
      setCanvases([]);
      return [];
    }
    const list = summariesOf(reply.fields['canvases']);
    setListError('');
    setCanvases(list);
    return list;
  }, [host]);

  useEffect(() => {
    void refresh().then((list) => {
      setCurrent((name) => (name === '' && list.length > 0 ? (list[0]?.name ?? '') : name));
    });
  }, [refresh]);

  const created = useCallback(
    (name: string) => {
      setCreating(false);
      setCurrent(name);
      void refresh();
    },
    [refresh],
  );

  const empty = canvases !== null && canvases.length === 0;

  return (
    <div className="cv-page">
      <nav className="cv-list" aria-label="画布清单">
        {creating ? (
          <NewCanvasForm host={host} onDone={created} onCancel={() => setCreating(false)} />
        ) : (
          <button type="button" className="btn cv-new" onClick={() => setCreating(true)}>
            <Icon name="plus" />
            新建画布
          </button>
        )}
        {listError === '' ? null : (
          <p className="cv-error" role="alert">
            {listError}
          </p>
        )}
        <ul className="cv-list-items">
          {(canvases ?? []).map((item) => (
            <li key={item.name}>
              <button
                type="button"
                className="cv-list-item"
                aria-current={item.name === current ? 'page' : undefined}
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
            <Board host={host} name={current} onSaved={() => void refresh()} />
          </ReactFlowProvider>
        ) : empty && !creating ? (
          <div className="cv-empty">
            <p>还没有画布，起个名字新建一个</p>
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
          if (event.key === 'Escape') onCancel();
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
  onSaved,
}: {
  readonly host: PluginHost;
  readonly name: string;
  readonly onSaved: () => void;
}) {
  const flow = useReactFlow<FlowNode>();
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [loadError, setLoadError] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [save, setSave] = useState<SaveState>({ kind: 'saved' });
  const stage = useRef<HTMLDivElement>(null);
  // 最近一次没存的内容；切走、关页时靠它补存。
  const pending = useRef<StoredCanvas | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 上层每次重画都给一个新的 onSaved；放进 ref，免得保存函数跟着换、卸载补存被误触发。
  const savedRef = useRef(onSaved);
  useEffect(() => {
    savedRef.current = onSaved;
  }, [onSaved]);

  useEffect(() => {
    let alive = true;
    void ask(host, 'canvas.load', { name }).then((reply) => {
      if (!alive) return;
      if (!reply.ok) {
        setLoadError(reply.error);
        return;
      }
      const canvas = canvasOf(reply.fields['canvas']);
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
  }, [host, name, setNodes, setEdges, flow]);

  const flush = useCallback(async (): Promise<void> => {
    const canvas = pending.current;
    if (canvas === null) return;
    pending.current = null;
    setSave({ kind: 'saving' });
    const reply = await ask(host, 'canvas.save', { name, canvas });
    if (reply.ok) {
      setSave({ kind: 'saved' });
      savedRef.current();
    } else {
      // 没存上的留着，下一次改动或切走时再试。
      pending.current = pending.current ?? canvas;
      setSave({ kind: 'failed', error: reply.error });
    }
  }, [host, name]);

  // 加载完以后每次改动都排一次保存；连续改只存最后一次。
  const firstRender = useRef(true);
  useEffect(() => {
    if (!loaded) return;
    if (firstRender.current) {
      firstRender.current = false;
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
  // 工具条下面那一行提示：放图、导出的结果；warn 是有几张没成。
  const [note, setNote] = useState<ExportOutcome | null>(null);
  const setImportNote = useCallback(
    (text: string) => setNote(text === '' ? null : { text, tone: 'warn' }),
    [],
  );
  // 放好的图摆上画布：at 是拖入的落点，不给就摆在视野正中；几张错开一点，选中最后一张。
  const placeImages = useCallback(
    (files: readonly { src: string; width?: number; height?: number }[], at?: XYPosition) => {
      if (files.length === 0) return;
      const center = at ?? viewCenter();
      const added: ImageFlowNode[] = files.map((file, index) => {
        const height =
          file.width !== undefined && file.height !== undefined && file.width > 0
            ? Math.round((IMAGE_NODE_WIDTH * file.height) / file.width)
            : IMAGE_NODE_WIDTH;
        return {
          id: newId('image'),
          type: 'image',
          position: {
            x: center.x - IMAGE_NODE_WIDTH / 2 + index * STAGGER,
            y: center.y - height / 2 + index * STAGGER,
          },
          width: IMAGE_NODE_WIDTH,
          height,
          data: { src: file.src },
          selected: index === files.length - 1,
        };
      });
      setNodes((list) => [...list.map((item) => ({ ...item, selected: false })), ...added]);
    },
    [setNodes, viewCenter],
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
    const skipped = Array.isArray(reply.fields['skipped']) ? reply.fields['skipped'].length : 0;
    setNote(placedNote(files.length, skipped));
    placeImages(files);
  }, [host, name, setImportNote, placeImages]);

  // 粘贴、拖入：图片字节经外壳直接落进素材文件夹，不走 64 KB 上限的命令通道。
  const addFiles = useCallback(
    async (picked: readonly File[], at?: XYPosition) => {
      const put = host.backend.putCanvasAsset;
      const images = picked.filter((file) => file.type.startsWith('image/'));
      if (images.length === 0) {
        setImportNote(UNSUPPORTED_NOTE);
        return;
      }
      if (put === undefined) {
        setImportNote('这一版风还不能粘贴或拖入图片，请点「图片」选择');
        return;
      }
      setImporting(true);
      setImportNote('');
      try {
        const payload = await Promise.all(
          images.map(async (file, index) => ({
            fileName: file.name === '' ? `粘贴-${Date.now().toString(36)}-${index}.png` : file.name,
            base64: await base64Of(file),
          })),
        );
        const files = importedOf(await put({ canvas: name, files: payload }));
        setNote(placedNote(files.length, picked.length - files.length));
        placeImages(files, at);
      } catch (error) {
        setImportNote(
          error instanceof Error && error.message !== '' ? error.message : UNSUPPORTED_NOTE,
        );
      } finally {
        setImporting(false);
      }
    },
    [host, name, setImportNote, placeImages],
  );

  useEffect(() => {
    if (!loaded) return undefined;
    const onPaste = (event: ClipboardEvent) => {
      if (isEditable(event.target)) return;
      const files = Array.from(event.clipboardData?.files ?? []);
      if (files.length === 0) return;
      event.preventDefault();
      void addFiles(files);
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, [loaded, addFiles]);

  const [dragging, setDragging] = useState(false);
  const onDragOver = useCallback((event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    // 不拦下来，Electron 会把拖进来的文件当成要打开的网页
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setDragging(true);
  }, []);
  const onDragLeave = useCallback((event: DragEvent<HTMLDivElement>) => {
    const next = event.relatedTarget;
    if (next instanceof Node && event.currentTarget.contains(next)) return;
    setDragging(false);
  }, []);
  const onDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      setDragging(false);
      const at = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY });
      void addFiles(Array.from(event.dataTransfer.files), at);
    },
    [addFiles, flow],
  );

  const addText = useCallback(() => {
    const center = viewCenter();
    const node: TextFlowNode = {
      id: newId('text'),
      type: 'text',
      position: {
        x: center.x - TEXT_NODE_SIZE.width / 2,
        y: center.y - TEXT_NODE_SIZE.height / 2,
      },
      width: TEXT_NODE_SIZE.width,
      height: TEXT_NODE_SIZE.height,
      data: { text: '' },
      selected: true,
    };
    setNodes((list) => [...list.map((item) => ({ ...item, selected: false })), node]);
  }, [setNodes, viewCenter]);

  const scope = useMemo(() => ({ host, name }), [host, name]);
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
      >
        {dragging ? (
          <div className="cv-drop-hint" aria-hidden="true">
            松开鼠标，把图片放进画布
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
              <button type="button" className="btn" onClick={addText} disabled={!loaded}>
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
                {note.text}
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
                <button type="button" className="btn btn-primary" onClick={addText}>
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
        没存上：{state.error}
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
