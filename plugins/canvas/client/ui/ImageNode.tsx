/**
 * 图片块：放进来的图按原比例显示；裁剪不改原件，只记一个裁剪框，显示时把框外的遮掉。
 * 选中时上方出「裁剪」「撤销」「加字」「九宫格」「标星」「多方案」；缩放锁定比例，免得图被拉变形。
 * 图上的字不改原图，叠在上面显示，导出时画进去；九宫格切出九块裁剪框，原图不动。
 */
import {
  Handle,
  NodeResizer,
  NodeToolbar,
  Position,
  useReactFlow,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import { useState, type CSSProperties } from 'react';
import type { Crop, Label } from './api';
import { useAsset } from './assets';
import { BlockTools } from './BlockTools';
import { useBoardTools } from './board-context';
import { CropDialog } from './CropDialog';
import { FULL, isFull, sizeFor } from './crop';
import { newId } from './flow-model';
import { LabelDialog } from './LabelDialog';
import { nineGrid } from './layout';
import { hexOfCss } from './svg-colors';

export interface ImageNodeData extends Record<string, unknown> {
  src: string;
  crop?: Crop;
  labels?: readonly Label[];
  starred?: boolean;
}
export type ImageFlowNode = Node<ImageNodeData, 'image'>;

/** 新放进来的图默认宽 320，高按原图比例。 */
export const IMAGE_NODE_WIDTH = 320;

/** 撤销不存历史：悬停说清只在这次有效、要回原图去哪儿。 */
export const UNDO_HINT = '撤销只在这次打开画布时有效；要回到原图，点裁剪里的「还原原图」';

/** 每块图片的裁剪历史，「撤销」一步步往回退；关掉画布就清空，不进画布文件。 */
const history = new Map<string, Crop[]>();

function frameStyle(crop: Crop): CSSProperties {
  return {
    width: `${100 / crop.width}%`,
    height: `${100 / crop.height}%`,
    left: `${(-crop.x / crop.width) * 100}%`,
    top: `${(-crop.y / crop.height) * 100}%`,
  };
}

export function ImageNode({ id, data, selected, width, height }: NodeProps<ImageFlowNode>) {
  const flow = useReactFlow();
  const tools = useBoardTools();
  const asset = useAsset(data.src);
  const [labeling, setLabeling] = useState(false);
  const labels = data.labels ?? [];
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const [cropping, setCropping] = useState(false);
  const [steps, setSteps] = useState(() => history.get(id)?.length ?? 0);
  const crop = data.crop ?? FULL;

  const apply = (next: Crop, remember: boolean): void => {
    if (remember) {
      history.set(id, [...(history.get(id) ?? []), crop]);
    }
    setSteps(history.get(id)?.length ?? 0);
    const size = natural === null ? null : sizeFor(next, natural, width ?? IMAGE_NODE_WIDTH);
    flow.updateNode(id, (node) => {
      const rest: Record<string, unknown> = { ...node.data };
      delete rest['crop'];
      return {
        data: isFull(next) ? rest : { ...rest, crop: next },
        ...(size === null ? {} : { width: size.width, height: size.height }),
      };
    });
  };

  const undo = (): void => {
    const list = history.get(id) ?? [];
    const previous = list.at(-1);
    if (previous === undefined) return;
    history.set(id, list.slice(0, -1));
    apply(previous, false);
  };

  const url = asset !== null && 'url' in asset ? asset.url : '';

  const split = (): void => {
    const ids = Array.from({ length: 9 }, () => newId('image'));
    const blocks = nineGrid(
      {
        id,
        type: 'image',
        position: flow.getNode(id)?.position ?? { x: 0, y: 0 },
        width: width ?? IMAGE_NODE_WIDTH,
        height: height ?? IMAGE_NODE_WIDTH,
        data,
      },
      crop,
      ids,
    );
    tools.addBlocks(blocks);
    tools.notify('切成了九块排在右边，原图没动', 'ok');
  };

  const removeLabel = (labelId: string): void => {
    const rest = labels.filter((item) => item.id !== labelId);
    flow.updateNode(id, (node) => {
      const next: Record<string, unknown> = { ...node.data };
      if (rest.length === 0) delete next['labels'];
      else next['labels'] = rest;
      return { data: next };
    });
  };

  return (
    <div
      className="cv-node cv-image"
      data-selected={selected ? 'true' : 'false'}
      data-starred={data.starred === true ? 'true' : undefined}
    >
      <NodeToolbar isVisible={selected && url !== ''} position={Position.Top}>
        <div className="cv-node-tools" role="toolbar" aria-label="图片">
          <button type="button" className="btn" onClick={() => setCropping(true)}>
            裁剪
          </button>
          <button
            type="button"
            className="btn"
            onClick={undo}
            disabled={steps === 0}
            title={UNDO_HINT}
          >
            撤销
          </button>
          <button type="button" className="btn" onClick={() => setLabeling(true)}>
            加字
          </button>
          <button type="button" className="btn" onClick={split}>
            九宫格
          </button>
          <BlockTools id={id} starred={data.starred === true} />
        </div>
      </NodeToolbar>
      <NodeResizer
        isVisible={selected}
        keepAspectRatio
        minWidth={64}
        minHeight={24}
        lineClassName="cv-resize-line"
        handleClassName="cv-resize-handle"
      />
      <Handle type="target" position={Position.Left} className="cv-port" />
      <div className="cv-image-frame">
        {asset === null ? (
          <span className="cv-image-note">正在放入图片…</span>
        ) : 'error' in asset ? (
          <span className="cv-image-note" role="alert">
            图片打不开：{asset.error}
          </span>
        ) : (
          <img
            className="cv-image-img"
            src={asset.url}
            alt=""
            draggable={false}
            style={frameStyle(crop)}
            onLoad={(event) =>
              setNatural({
                width: event.currentTarget.naturalWidth,
                height: event.currentTarget.naturalHeight,
              })
            }
          />
        )}
        {labels.map((label) => (
          <span
            key={label.id}
            className="cv-label"
            style={{
              left: `${label.x * 100}%`,
              top: `${label.y * 100}%`,
              fontSize: `${label.size * 100}cqh`,
              ...(label.color === undefined ? {} : { color: label.color }),
            }}
          >
            {label.text}
            {selected ? (
              <button
                type="button"
                className="cv-label-remove nodrag"
                aria-label={`去掉图上的「${label.text}」`}
                onClick={() => removeLabel(label.id)}
              >
                ×
              </button>
            ) : null}
          </span>
        ))}
      </div>
      <Handle type="source" position={Position.Right} className="cv-port" />
      {labeling ? (
        <LabelDialog
          color={hexOfCss(getComputedStyle(document.body).color) ?? 'black'}
          onCancel={() => setLabeling(false)}
          onDone={(draft) => {
            setLabeling(false);
            const label: Label = { id: newId('label'), ...draft };
            flow.updateNodeData(id, { labels: [...labels, label] });
          }}
        />
      ) : null}
      {cropping && url !== '' ? (
        <CropDialog
          url={url}
          initial={crop}
          onCancel={() => setCropping(false)}
          onDone={(next) => {
            setCropping(false);
            apply(next, true);
          }}
        />
      ) : null}
    </div>
  );
}
