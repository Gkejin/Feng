/**
 * 文字块：写要求、风格参考。顶上一条是拖动把手，下面整块是编辑框；
 * 编辑框标 nodrag、nowheel，在里面选字、滚动不会拖动画布。选中时四角出缩放手柄。
 * 刚新建的文字块光标直接落进编辑框，不用再点一下。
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
import { useCallback, useEffect, useRef, type ChangeEvent } from 'react';
import { BlockTools } from './BlockTools';

export interface TextNodeData extends Record<string, unknown> {
  text: string;
  starred?: boolean;
}
export type TextFlowNode = Node<TextNodeData, 'text'>;

/** 新建文字块的默认大小；能缩到的最小值见 MIN_SIZE。 */
export const TEXT_NODE_SIZE = { width: 240, height: 140 } as const;
const MIN_SIZE = { width: 160, height: 88 } as const;

/** 刚新建、等着落光标的文字块；落过一次就拿掉，重新打开画布不会抢焦点。 */
const fresh = new Set<string>();

export function focusWhenShown(id: string): void {
  fresh.add(id);
}

export function TextNode({ id, data, selected }: NodeProps<TextFlowNode>) {
  const flow = useReactFlow<TextFlowNode>();
  const field = useRef<HTMLTextAreaElement>(null);
  const onChange = useCallback(
    (event: ChangeEvent<HTMLTextAreaElement>) => {
      const text = event.target.value;
      flow.updateNodeData(id, { text });
    },
    [flow, id],
  );

  useEffect(() => {
    if (!fresh.has(id)) return;
    fresh.delete(id);
    const area = field.current;
    if (area === null) return;
    area.focus({ preventScroll: true });
    area.setSelectionRange(area.value.length, area.value.length);
  }, [id]);

  return (
    <div
      className="cv-node"
      data-selected={selected ? 'true' : 'false'}
      data-starred={data.starred === true ? 'true' : undefined}
    >
      <NodeToolbar isVisible={selected} position={Position.Top}>
        <div className="cv-node-tools" role="toolbar" aria-label="文字块">
          <BlockTools id={id} starred={data.starred === true} />
        </div>
      </NodeToolbar>
      <NodeResizer
        isVisible={selected}
        minWidth={MIN_SIZE.width}
        minHeight={MIN_SIZE.height}
        lineClassName="cv-resize-line"
        handleClassName="cv-resize-handle"
      />
      <Handle type="target" position={Position.Left} className="cv-port" />
      <div className="cv-node-head">
        文字
        {data.starred === true ? <span className="cv-star">已标星</span> : null}
      </div>
      <textarea
        ref={field}
        className="cv-node-text nodrag nowheel"
        value={data.text}
        placeholder="写要求、风格参考……"
        aria-label="文字内容"
        onChange={onChange}
      />
      <Handle type="source" position={Position.Right} className="cv-port" />
    </div>
  );
}
