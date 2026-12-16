/**
 * 矢量块：SVG 素材。放大不糊；选中时能「改颜色」：列出图里用到的颜色，一个个换成新的，
 * 换好另存一份新素材，原件不动，块指向新的那份。
 */
import { Dialog } from '@host';
import {
  Handle,
  NodeResizer,
  NodeToolbar,
  Position,
  useReactFlow,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import { useState } from 'react';
import { useAsset } from './assets';
import { BlockTools } from './BlockTools';
import { useBoardTools } from './board-context';
import { base64OfText, colorsIn, recolor, svgTextOf } from './svg-colors';

export interface VectorNodeData extends Record<string, unknown> {
  src: string;
  starred?: boolean;
}
export type VectorFlowNode = Node<VectorNodeData, 'vector'>;

/** 一张图里最多列这么多种颜色，再多的说明里提一句。 */
const MAX_COLORS = 12;

export function VectorNode({ id, data, selected }: NodeProps<VectorFlowNode>) {
  const flow = useReactFlow();
  const tools = useBoardTools();
  const asset = useAsset(data.src);
  const [editing, setEditing] = useState(false);
  const url = asset !== null && 'url' in asset ? asset.url : '';
  const svg = url === '' ? null : svgTextOf(url);

  return (
    <div
      className="cv-node cv-image"
      data-selected={selected ? 'true' : 'false'}
      data-starred={data.starred === true ? 'true' : undefined}
    >
      <NodeToolbar isVisible={selected} position={Position.Top}>
        <div className="cv-node-tools" role="toolbar" aria-label="矢量块">
          <button
            type="button"
            className="btn"
            disabled={svg === null}
            onClick={() => setEditing(true)}
          >
            改颜色
          </button>
          <BlockTools id={id} starred={data.starred === true} />
        </div>
      </NodeToolbar>
      <NodeResizer
        isVisible={selected}
        keepAspectRatio
        minWidth={48}
        minHeight={48}
        lineClassName="cv-resize-line"
        handleClassName="cv-resize-handle"
      />
      <Handle type="target" position={Position.Left} className="cv-port" />
      <div className="cv-image-frame">
        {asset === null ? (
          <span className="cv-image-note">正在读矢量图…</span>
        ) : 'error' in asset ? (
          <span className="cv-image-note" role="alert">
            矢量图打不开：{asset.error}
          </span>
        ) : (
          <img className="cv-vector-img" src={asset.url} alt="" draggable={false} />
        )}
      </div>
      <Handle type="source" position={Position.Right} className="cv-port" />
      {editing && svg !== null ? (
        <RecolorDialog
          svg={svg}
          onCancel={() => setEditing(false)}
          onDone={async (next) => {
            const stem =
              data.src
                .split('/')
                .pop()
                ?.replace(/\.svg$/iu, '') ?? '矢量';
            try {
              const [saved] = await tools.putFiles([
                { fileName: `${stem}-改色.svg`, base64: base64OfText(next) },
              ]);
              if (saved === undefined) throw new Error('新颜色的那份没存上');
              flow.updateNodeData(id, { src: saved.src });
              setEditing(false);
              tools.notify('颜色改好了，原来那份还在素材里', 'ok');
            } catch (error: unknown) {
              tools.notify(
                `颜色没改成：${error instanceof Error ? error.message : '再试一次'}`,
                'warn',
              );
            }
          }}
        />
      ) : null}
    </div>
  );
}

function RecolorDialog({
  svg,
  onCancel,
  onDone,
}: {
  readonly svg: string;
  readonly onCancel: () => void;
  readonly onDone: (next: string) => Promise<void>;
}) {
  const all = colorsIn(svg);
  const shown = all.slice(0, MAX_COLORS);
  const [swaps, setSwaps] = useState<ReadonlyMap<string, string>>(new Map());
  const [busy, setBusy] = useState(false);

  return (
    <Dialog.Root open onOpenChange={(open) => (open || busy ? undefined : onCancel())}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog" aria-describedby={undefined}>
          <Dialog.Title className="dialog-title">改矢量图的颜色</Dialog.Title>
          {shown.length === 0 ? (
            <p>这张图里没找到能直接改的颜色，可能用的是渐变或图案</p>
          ) : (
            <ul className="cv-swatches">
              {shown.map((color) => (
                <li key={color} className="cv-swatch-row">
                  <span className="cv-swatch-name">原来的 {color}</span>
                  <input
                    className="cv-color"
                    type="color"
                    aria-label={`把 ${color} 换成`}
                    value={swaps.get(color) ?? color}
                    onChange={(event) => {
                      const next = new Map(swaps);
                      next.set(color, event.target.value);
                      setSwaps(next);
                    }}
                  />
                </li>
              ))}
            </ul>
          )}
          {all.length > shown.length ? (
            <p>图里还有 {all.length - shown.length} 种用得少的颜色，这一版没列出来</p>
          ) : null}
          <div className="dialog-actions">
            <button type="button" className="btn" disabled={busy} onClick={onCancel}>
              取消
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || swaps.size === 0}
              onClick={() => {
                setBusy(true);
                void onDone(recolor(svg, swaps)).finally(() => setBusy(false));
              }}
            >
              {busy ? '正在保存…' : '换上新颜色'}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
