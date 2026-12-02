/**
 * 文字块：写要求、风格参考。顶上一条是拖动把手，下面整块是编辑框；
 * 编辑框标 nodrag、nowheel，在里面选字、滚动不会拖动画布。选中时四角出缩放手柄。
 */
import {
  Handle,
  NodeResizer,
  Position,
  useReactFlow,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import { useCallback, type ChangeEvent } from 'react';

export interface TextNodeData extends Record<string, unknown> {
  text: string;
}
export type TextFlowNode = Node<TextNodeData, 'text'>;

/** 新建文字块的默认大小；能缩到的最小值见 MIN_SIZE。 */
export const TEXT_NODE_SIZE = { width: 240, height: 140 } as const;
const MIN_SIZE = { width: 160, height: 88 } as const;

export function TextNode({ id, data, selected }: NodeProps<TextFlowNode>) {
  const flow = useReactFlow<TextFlowNode>();
  const onChange = useCallback(
    (event: ChangeEvent<HTMLTextAreaElement>) => {
      const text = event.target.value;
      flow.updateNodeData(id, { text });
    },
    [flow, id],
  );

  return (
    <div className="cv-node" data-selected={selected ? 'true' : 'false'}>
      <NodeResizer
        isVisible={selected}
        minWidth={MIN_SIZE.width}
        minHeight={MIN_SIZE.height}
        lineClassName="cv-resize-line"
        handleClassName="cv-resize-handle"
      />
      <Handle type="target" position={Position.Left} className="cv-port" />
      <div className="cv-node-head">文字</div>
      <textarea
        className="cv-node-text nodrag nowheel"
        value={data.text}
        placeholder="写要求、风格参考……"
        aria-label="文字块内容"
        onChange={onChange}
      />
      <Handle type="source" position={Position.Right} className="cv-port" />
    </div>
  );
}
