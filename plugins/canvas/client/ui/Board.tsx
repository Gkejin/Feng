/**
 * 一张画布的画板：文字、图片、矢量、视频四种块，连线，工具条，导出台，存盘状态。
 * 读存在 use-canvas-file，放素材在 use-board-import；块里的按钮经 BoardToolsContext 改画板。
 */
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  Panel,
  ReactFlow,
  addEdge,
  useReactFlow,
  useStore,
  type Connection,
  type NodeTypes,
  type XYPosition,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { CHAT_COMPOSER, Dialog, Icon, useService, WORKSPACE, type PluginHost } from '@host';
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { ask, trimOf } from './api';
import { CanvasScopeContext, readAsset } from './assets';
import { BoardToolbar } from './BoardToolbar';
import { BoardToolsContext, type BoardTools, type PutFile } from './board-context';
import { lookOf } from './compose';
import { ExportDialog, type ExportOutcome } from './ExportDialog';
import { ExportedLine } from './ExportedLine';
import { boundsOf, DEFAULT_SIZE, needsMinimap, newId, type BoardNode } from './flow-model';
import { ImageNode } from './ImageNode';
import { placeTemplate, unstarredVariants, type Placed, type Template } from './layout';
import { dragKindOf, isEditable, type DragKind } from './paste';
import type { PlaceRequest } from './place-request';
import { addToSession, canvasQuoteOf } from './quote';
import { sendBackDraft } from './send-back';
import { focusWhenShown, TextNode } from './TextNode';
import { gridOf, useBoardImport } from './use-board-import';
import { useCanvasFile, type SaveState } from './use-canvas-file';
import { VectorNode } from './VectorNode';
import { VideoNode } from './VideoNode';
import { base64OfBlob, stitchClips, stitchOrder } from './video';

const NODE_TYPES = {
  text: TextNode,
  image: ImageNode,
  vector: VectorNode,
  video: VideoNode,
} as unknown as NodeTypes;

/** 新加的块放在已有块右边这么远。 */
const GAP = 40;

// 拖进来时盖层那句话：是图片、视频才说「放在这里」，别的当场说清，不等松手再翻脸。
const DROP_HINTS: Readonly<Record<Exclude<DragKind, null>, string>> = {
  image: '松开鼠标，放在这里',
  file: '这里只能放图片或视频',
  web: '网页里的图片拖不进来，右键「复制图片」再按 Ctrl+V',
};

const COMPOSER = 'textarea[aria-label="消息输入框"]';

export function Board({
  host,
  name,
  place,
  onSaved,
  onImportingChange,
  flushRef,
}: {
  readonly host: PluginHost;
  readonly name: string;
  /** 对话里「放进画布」等着放的那张图；读好画布后放到视野正中。 */
  readonly place: PlaceRequest | null;
  readonly onSaved: () => void;
  /** 导入开始、结束时告诉画布页，好让它把换画布的入口灰掉。 */
  readonly onImportingChange: (importing: boolean) => void;
  /** 交给画布页：改名、删除这张之前先把没存的存掉。 */
  readonly flushRef: { current: () => Promise<void> };
}) {
  const flow = useReactFlow<BoardNode>();
  // 工具条下面那一行提示：放图、导出的结果、存盘撞上别处改过；warn 是有几块没成或没存上。
  const [note, setNote] = useState<ExportOutcome | null>(null);
  const notify = useCallback((text: string, tone: 'ok' | 'warn') => setNote({ text, tone }), []);
  const file = useCanvasFile({ host, name, onSaved, onNotice: notify });
  const { nodes, edges, setNodes, setEdges, loaded } = file;
  useEffect(() => {
    flushRef.current = file.flushNow;
    return () => {
      flushRef.current = () => Promise.resolve();
    };
  }, [flushRef, file.flushNow]);
  const stage = useRef<HTMLDivElement>(null);
  const scope = useMemo(() => ({ host, name }), [host, name]);

  const viewCenter = useCallback((): XYPosition => {
    const rect = stage.current?.getBoundingClientRect();
    return rect === undefined
      ? { x: 0, y: 0 }
      : flow.screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
  }, [flow]);

  // 鼠标最后停在画布上的位置：Ctrl+V 贴到鼠标那儿，鼠标不在画布上才贴到视野正中。
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const anchor = useCallback(
    (): XYPosition =>
      pointer.current === null ? viewCenter() : flow.screenToFlowPosition(pointer.current),
    [flow, viewCenter],
  );

  /** 加几块：一批全选中，顺手就能整批挪走或删掉。 */
  const addBlocks = useCallback(
    (
      blocks: readonly Placed[],
      links: readonly { id: string; source: string; target: string }[] = [],
    ) => {
      if (blocks.length === 0) return;
      setNodes((list) => [
        ...list.map((item) => ({ ...item, selected: false })),
        ...blocks.map((block): BoardNode => ({
          id: block.id,
          type: block.type,
          position: { ...block.position },
          width: block.width,
          height: block.height,
          data: { ...block.data },
          selected: true,
        })),
      ]);
      if (links.length > 0) setEdges((list) => [...list, ...links.map((link) => ({ ...link }))]);
    },
    [setNodes, setEdges],
  );

  const placeBlocks = useCallback(
    (files: readonly PutFile[], at: XYPosition) => {
      const taken = (x: number, y: number): boolean =>
        flow
          .getNodes()
          .some((node) => Math.abs(node.position.x - x) < 8 && Math.abs(node.position.y - y) < 8);
      addBlocks(gridOf(files, at, taken));
    },
    [flow, addBlocks],
  );

  const imports = useBoardImport({
    host,
    name,
    loaded,
    place,
    center: viewCenter,
    placeBlocks,
    setNote,
  });
  const { importing, addFiles, putFiles } = imports;
  useEffect(() => {
    onImportingChange(importing);
  }, [importing, onImportingChange]);

  const tools = useMemo<BoardTools>(
    () => ({ putFiles, addBlocks, notify }),
    [putFiles, addBlocks, notify],
  );

  // 放好的提示 4 秒后自己收；没放进来的警告、带按钮的导出结果留着，等人点 × 或下一次放图。
  useEffect(() => {
    if (note?.tone !== 'ok' || note.exported !== undefined) return undefined;
    const timer = window.setTimeout(() => setNote(null), 4000);
    return () => window.clearTimeout(timer);
  }, [note]);

  const onConnect = useCallback(
    (connection: Connection) =>
      setEdges((list) => addEdge({ ...connection, id: newId('e') }, list)),
    [setEdges],
  );

  /** 加一个文字块；点「文字」新建的光标直接落进去，不用再点一下。 */
  const addText = useCallback(
    (text = '', at?: XYPosition) => {
      const center = at ?? viewCenter();
      const size = DEFAULT_SIZE.text;
      const id = newId('text');
      if (text === '') focusWhenShown(id);
      addBlocks([
        {
          id,
          type: 'text',
          position: { x: center.x - size.width / 2, y: center.y - size.height / 2 },
          width: size.width,
          height: size.height,
          data: { text },
        },
      ]);
    },
    [addBlocks, viewCenter],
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
        setNote({
          text: '网页里的图片拖不进来：在网页上右键「复制图片」，再到画布按 Ctrl+V',
          tone: 'warn',
        });
        return;
      }
      const at = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY });
      void addFiles(Array.from(event.dataTransfer.files), at);
    },
    [addFiles, flow],
  );

  // 模板放在视野里、已有东西的右边，不压着旧块。
  const addTemplate = useCallback(
    (template: Template) => {
      const center = viewCenter();
      const bounds = boundsOf(flow.getNodes());
      const at =
        bounds === null
          ? { x: center.x - 320, y: center.y - 120 }
          : { x: bounds.x + bounds.width + GAP, y: bounds.y };
      const placed = placeTemplate(
        template,
        at,
        template.blocks.map(() => newId('text')),
        template.links.map(() => newId('e')),
      );
      addBlocks(placed.nodes, placed.edges);
    },
    [flow, viewCenter, addBlocks],
  );

  const selected = nodes.filter((node) => node.selected === true);
  const selectedVideos = selected.filter((node) => node.type === 'video');

  // 「接成一段视频」：选中的视频块顺着连线（没连线按从左到右）一段接一段，只放各自时间条那段。
  const [stitching, setStitching] = useState(false);
  const stitch = useCallback(async () => {
    if (stitching || selectedVideos.length === 0) return;
    setStitching(true);
    try {
      const order = stitchOrder(
        selectedVideos.map((node) => ({ id: node.id, x: node.position.x, y: node.position.y })),
        edges,
      );
      const byId = new Map(selectedVideos.map((node) => [node.id, node]));
      const clips = await Promise.all(
        order.map(async (id) => {
          const node = byId.get(id);
          const src = typeof node?.data.src === 'string' ? node.data.src : '';
          const trim = trimOf(node?.data.trim);
          return { url: await readAsset(scope, src), ...(trim === undefined ? {} : { trim }) };
        }),
      );
      setNote({ text: '正在接视频，接的时候会按原速放一遍，别关画布', tone: 'ok' });
      const blob = await stitchClips(clips, () => undefined);
      const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/gu, '');
      const [saved] = await putFiles([
        { fileName: `${name}-接好的-${stamp}.webm`, base64: await base64OfBlob(blob) },
      ]);
      if (saved === undefined) throw new Error('接好的视频没存上');
      const bounds = boundsOf(selectedVideos);
      const last = order.at(-1);
      const id = newId('video');
      addBlocks(
        [
          {
            id,
            type: 'video',
            position: {
              x: (bounds?.x ?? 0) + (bounds?.width ?? 0) + GAP,
              y: bounds?.y ?? 0,
            },
            width: DEFAULT_SIZE.video.width,
            height: DEFAULT_SIZE.video.height,
            data: { src: saved.src },
          },
        ],
        last === undefined ? [] : [{ id: newId('e'), source: last, target: id }],
      );
      setNote({ text: '接好了，新视频放在右边', tone: 'ok' });
    } catch (error: unknown) {
      host.log.error('接视频没成', error);
      setNote({
        text: `视频没接成：${error instanceof Error ? error.message : '再试一次'}`,
        tone: 'warn',
      });
    } finally {
      setStitching(false);
    }
  }, [stitching, selectedVideos, edges, scope, putFiles, name, addBlocks, host]);

  // 「添加到会话」：选中的块写成一段引用挂到中栏正在看的那个对话的输入框上（和时间线划选同一条路），
  // 素材原件挂成附件。只挂不发。
  const workspace = useService(WORKSPACE);
  const composer = useService(CHAT_COMPOSER);
  const focusComposer = useCallback(() => {
    host.layout.show('center');
    window.requestAnimationFrame(() =>
      document.querySelector<HTMLTextAreaElement>(COMPOSER)?.focus(),
    );
  }, [host]);
  const quote = useCallback(async () => {
    const picked = canvasQuoteOf(name, selected);
    if (picked === null) return;
    if (workspace === undefined) {
      setNote({ text: '群聊没开，加不进会话：先在插件中心打开群聊', tone: 'warn' });
      return;
    }
    const srcs = selected.flatMap((node) =>
      node.type !== 'text' && typeof node.data.src === 'string' ? [node.data.src] : [],
    );
    let files: { name: string; path: string }[] = [];
    if (srcs.length > 0) {
      const reply = await ask(host, 'canvas.paths', { name, srcs });
      if (!reply.ok) {
        setNote({ text: `没加进会话：${reply.error}`, tone: 'warn' });
        return;
      }
      const paths = Array.isArray(reply.fields['paths']) ? reply.fields['paths'] : [];
      files = paths.flatMap((item: unknown) => {
        if (typeof item !== 'object' || item === null) return [];
        const path = (item as Record<string, unknown>)['path'];
        return typeof path === 'string' ? [{ name: path.split(/[\\/]/u).pop() ?? path, path }] : [];
      });
    }
    const problem = addToSession(composer, workspace, picked, files);
    if (problem !== '') {
      setNote({ text: problem, tone: 'warn' });
      return;
    }
    focusComposer();
  }, [selected, workspace, composer, host, name, focusComposer]);

  const sendBack = useCallback(
    (written: readonly string[]) => {
      const problem = sendBackDraft(workspace, written);
      if (problem !== '') {
        setNote({ text: problem, tone: 'warn' });
        return;
      }
      focusComposer();
    },
    [workspace, focusComposer],
  );

  // 清理没标星的方案：先问一句再删，删掉的块不进回收站，素材文件还在。
  const doomed = useMemo(() => unstarredVariants(nodes, edges), [nodes, edges]);
  const [cleaning, setCleaning] = useState(false);
  const clean = useCallback(() => {
    const gone = new Set(doomed);
    setNodes((list) => list.filter((node) => !gone.has(node.id)));
    setEdges((list) => list.filter((edge) => !gone.has(edge.source) && !gone.has(edge.target)));
    setCleaning(false);
    setNote({ text: `清掉了 ${gone.size} 块没标星的方案`, tone: 'ok' });
  }, [doomed, setNodes, setEdges]);

  // 小地图：画上的东西一屏放不下才出，一屏看得全时它只是一块挡视线的框。
  const viewWidth = useStore((state) => state.width);
  const viewHeight = useStore((state) => state.height);
  const zoom = useStore((state) => state.transform[2]);
  const minimap = needsMinimap(boundsOf(nodes), zoom, { width: viewWidth, height: viewHeight });

  const [exporting, setExporting] = useState(false);

  if (file.loadError !== '') {
    return (
      <div className="cv-empty">
        <p>
          「{name}」打不开：{file.loadError}
        </p>
      </div>
    );
  }

  return (
    <CanvasScopeContext.Provider value={scope}>
      <BoardToolsContext.Provider value={tools}>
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
              <span className="cv-drop-hint-text">正在放入…</span>
            </div>
          ) : null}
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={NODE_TYPES}
            onNodesChange={file.onNodesChange}
            onEdgesChange={file.onEdgesChange}
            onConnect={onConnect}
            deleteKeyCode={['Backspace', 'Delete']}
            minZoom={0.1}
            maxZoom={4}
            proOptions={{ hideAttribution: true }}
            aria-label={`画布「${name}」`}
          >
            <Background variant={BackgroundVariant.Dots} gap={24} size={1} />
            <Controls showInteractive={false} />
            {minimap ? <MiniMap pannable zoomable ariaLabel="画布缩略图" /> : null}
            {/* 工具条和保存状态放同一行：左栏常驻后中栏变窄，分开两块时保存状态会压住工具条右头的按钮。 */}
            <Panel position="top-left" className="cv-topbar">
              <div className="cv-topbar-row">
                <BoardToolbar
                  state={{
                    loaded,
                    importing,
                    blocks: nodes.length,
                    selected: selected.length,
                    selectedVideos: selectedVideos.length,
                    unstarred: doomed.length,
                    stitching,
                  }}
                  onText={() => addText()}
                  onImages={() => void imports.addImages()}
                  onVideos={(files) => void addFiles(files, viewCenter())}
                  onTemplate={addTemplate}
                  onStitch={() => void stitch()}
                  onQuote={() => void quote()}
                  onClean={() => setCleaning(true)}
                  onExport={() => {
                    setNote(null);
                    setExporting(true);
                  }}
                />
                <SaveStatus state={file.save} onRetry={() => void file.flush()} />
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
            {loaded && nodes.length === 0 ? (
              <div className="cv-empty-card">
                <p className="cv-empty-title">这张画布还是空的</p>
                <p className="cv-empty-note">
                  点左上角加文字、图片或视频，也可以把文件拖进来，或按 Ctrl+V 粘贴
                </p>
              </div>
            ) : null}
          </ReactFlow>
        </div>
        {exporting ? (
          <ExportDialog
            host={host}
            name={name}
            nodes={nodes}
            readUrl={(src) => readAsset(scope, src)}
            look={() => lookOf(stage.current)}
            onClose={(outcome) => {
              setExporting(false);
              if (outcome !== null) setNote(outcome);
            }}
          />
        ) : null}
        {cleaning ? (
          <Dialog.Root open onOpenChange={(open) => (open ? undefined : setCleaning(false))}>
            <Dialog.Portal>
              <Dialog.Overlay className="dialog-overlay" />
              <Dialog.Content
                className="dialog"
                role="alertdialog"
                aria-describedby="cv-clean-what"
              >
                <Dialog.Title className="dialog-title">
                  清掉 {doomed.length} 块没标星的方案？
                </Dialog.Title>
                <p id="cv-clean-what">
                  只清已经标了星的那几组里没标星、也没连线的块；素材文件还在画布文件夹里。
                </p>
                <div className="dialog-actions">
                  <button
                    type="button"
                    className="btn"
                    autoFocus
                    onClick={() => setCleaning(false)}
                  >
                    取消
                  </button>
                  <button type="button" className="btn btn-danger" onClick={clean}>
                    清掉
                  </button>
                </div>
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>
        ) : null}
      </BoardToolsContext.Provider>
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
