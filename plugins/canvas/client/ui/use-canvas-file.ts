/**
 * 一张画布的读和存：读磁盘上最新的，改动停 0.8 秒自动存，切走、关页时把没存的立刻存掉。
 * 存盘撞上别处先存过就换成最新的；成员（风或别的命令行成员）用画布工具改了这张画布，
 * 后端推一句 changed，这边存完手上的再读一遍最新的，两边都不丢。
 */
import { useEdgesState, useNodesState, useReactFlow, type Edge } from '@xyflow/react';
import type { PluginHost } from '@host';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ask, canvasOf, changedOf, CONFLICT_TEXT, summariesOf, type StoredCanvas } from './api';
import { toFlowNodes, toStored, type BoardNode } from './flow-model';
import { listedVersionOf, replyVersionOf, saveFieldsOf } from './save-version';

const SAVE_DELAY_MS = 800;
const STATE_EVENT = 'canvas/state';

export type SaveState = { kind: 'saved' } | { kind: 'saving' } | { kind: 'failed'; error: string };

export function useCanvasFile({
  host,
  name,
  onSaved,
  onNotice,
}: {
  readonly host: PluginHost;
  readonly name: string;
  readonly onSaved: () => void;
  /** 换成了最新的那一刻在工具条下面说一句。 */
  readonly onNotice: (text: string, tone: 'ok' | 'warn') => void;
}) {
  const flow = useReactFlow<BoardNode>();
  const [nodes, setNodes, onNodesChange] = useNodesState<BoardNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [loadError, setLoadError] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [save, setSave] = useState<SaveState>({ kind: 'saved' });
  // 读到或存好这张画布时它的 updatedAt：存盘带上，别处先存过后端回冲突，不悄悄盖掉。
  const base = useRef<number | null>(null);
  // 正在存的那一次：下一次等它存完、拿到新基线再发。
  const inflight = useRef<Promise<void>>(Promise.resolve());
  // 换成最新画布那一下不算用户改动，不排保存。
  const skipSave = useRef(false);
  const pending = useRef<StoredCanvas | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedRef = useRef(onSaved);
  const noticeRef = useRef(onNotice);
  useEffect(() => {
    savedRef.current = onSaved;
    noticeRef.current = onNotice;
  }, [onSaved, onNotice]);

  /** 读磁盘上最新的这张画布和它的版本：先查清单拿 updatedAt 再读内容。 */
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

  /** 换上一份画布：保留画板上原来选中的块，免得成员一改，手上选的全丢。 */
  const replace = useCallback(
    (canvas: StoredCanvas) => {
      skipSave.current = true;
      setNodes((list) => {
        const picked = new Set(
          list.filter((node) => node.selected === true).map((node) => node.id),
        );
        return toFlowNodes(canvas).map((node) =>
          picked.has(node.id) ? { ...node, selected: true } : node,
        );
      });
      setEdges(canvas.edges.map((edge) => ({ ...edge })));
    },
    [setNodes, setEdges],
  );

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
      replace(canvas);
      setSave({ kind: 'saved' });
      noticeRef.current(CONFLICT_TEXT, 'warn');
      savedRef.current();
    },
    [readLatest, replace],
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

  // 成员改了这张画布：手上没存的先存（撞了冲突就按冲突换最新），再读最新的换上。
  useEffect(() => {
    if (!loaded) return undefined;
    return host.events.on(STATE_EVENT, (event) => {
      const changed = changedOf(event);
      if (changed?.['name'] !== name || changed['by'] !== 'member') return;
      if (timer.current !== null) clearTimeout(timer.current);
      void flush()
        .then(readLatest)
        .then((latest) => {
          if (!latest.ok) return;
          base.current = latest.version;
          replace(latest.canvas);
          noticeRef.current('成员刚改了这张画布，已换成最新的', 'ok');
          savedRef.current();
        });
    });
  }, [loaded, host, name, flush, readLatest, replace]);

  /** 不等 0.8 秒，把手上没存的立刻存掉（改名、删除这张之前用）。 */
  const flushNow = useCallback((): Promise<void> => {
    if (timer.current !== null) clearTimeout(timer.current);
    return flush();
  }, [flush]);

  return {
    flushNow,
    nodes,
    edges,
    setNodes,
    setEdges,
    onNodesChange,
    onEdgesChange,
    loaded,
    loadError,
    save,
    flush,
  };
}
