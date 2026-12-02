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
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Icon, useHost, type PluginHost } from '@host';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ask, canvasOf, summariesOf, type CanvasSummary, type StoredCanvas } from './api';
import { TEXT_NODE_SIZE, TextNode, type TextFlowNode } from './TextNode';

const NODE_TYPES = { text: TextNode };
const SAVE_DELAY_MS = 800;

type SaveState = { kind: 'saved' } | { kind: 'saving' } | { kind: 'failed'; error: string };

function toFlowNodes(canvas: StoredCanvas): TextFlowNode[] {
  return canvas.nodes.map((node) => ({
    id: node.id,
    type: 'text',
    position: node.position,
    width: node.data.width ?? TEXT_NODE_SIZE.width,
    height: node.data.height ?? TEXT_NODE_SIZE.height,
    data: { text: node.data.text },
  }));
}

function toStored(nodes: readonly TextFlowNode[], edges: readonly Edge[]): StoredCanvas {
  return {
    nodes: nodes.map((node) => ({
      id: node.id,
      type: 'text',
      position: { x: Math.round(node.position.x), y: Math.round(node.position.y) },
      data: {
        text: node.data.text,
        width: Math.round(node.measured?.width ?? node.width ?? TEXT_NODE_SIZE.width),
        height: Math.round(node.measured?.height ?? node.height ?? TEXT_NODE_SIZE.height),
      },
    })),
    edges: edges.map((edge) => ({ id: edge.id, source: edge.source, target: edge.target })),
  };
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
      setListError(`画布清单读不出来：${reply.error}`);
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
            <p>还没有画布</p>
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
          {busy ? '正在建…' : '建好'}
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
  const flow = useReactFlow<TextFlowNode>();
  const [nodes, setNodes, onNodesChange] = useNodesState<TextFlowNode>([]);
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
    });
    return () => {
      alive = false;
    };
  }, [host, name, setNodes, setEdges]);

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

  const addText = useCallback(() => {
    const rect = stage.current?.getBoundingClientRect();
    const center =
      rect === undefined
        ? { x: 0, y: 0 }
        : flow.screenToFlowPosition({
            x: rect.left + rect.width / 2,
            y: rect.top + rect.height / 2,
          });
    const node: TextFlowNode = {
      id: newId('text'),
      type: 'text',
      position: { x: center.x - TEXT_NODE_SIZE.width / 2, y: center.y - TEXT_NODE_SIZE.height / 2 },
      width: TEXT_NODE_SIZE.width,
      height: TEXT_NODE_SIZE.height,
      data: { text: '' },
      selected: true,
    };
    setNodes((list) => [...list.map((item) => ({ ...item, selected: false })), node]);
  }, [flow, setNodes]);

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
    <div className="cv-flow" ref={stage}>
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
        fitView={nodes.length > 0}
        aria-label={`画布「${name}」`}
      >
        <Background variant={BackgroundVariant.Dots} gap={24} size={1} />
        <Controls showInteractive={false} />
        <MiniMap pannable zoomable />
        <Panel position="top-left">
          <div className="cv-toolbar" role="toolbar" aria-label="往画布上放">
            <button type="button" className="btn" onClick={addText} disabled={!loaded}>
              <Icon name="pencil" />
              文字块
            </button>
          </div>
        </Panel>
        <Panel position="top-right">
          <SaveStatus state={save} onRetry={() => void flush()} />
        </Panel>
        {loaded && nodes.length === 0 ? (
          <div className="cv-hint">点左上角「文字块」放第一块</div>
        ) : null}
      </ReactFlow>
    </div>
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
