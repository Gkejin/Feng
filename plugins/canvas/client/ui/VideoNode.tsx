/**
 * 视频块：放 MP4、WebM。选中时能「截帧」（当前画面存成一张图，放在右边连上）、
 * 设时间条（从这里开始、到这里结束、整段），播放和拼接都只用这一段。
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
import { useRef, useState } from 'react';
import type { Trim } from './api';
import { useAsset } from './assets';
import { BlockTools } from './BlockTools';
import { useBoardTools } from './board-context';
import { DEFAULT_SIZE, newId } from './flow-model';
import { clockOf, grabFrame, spanOf } from './video';

export interface VideoNodeData extends Record<string, unknown> {
  src: string;
  trim?: Trim;
  starred?: boolean;
}
export type VideoFlowNode = Node<VideoNodeData, 'video'>;

export function VideoNode({
  id,
  data,
  selected,
  width,
  positionAbsoluteX,
  positionAbsoluteY,
}: NodeProps<VideoFlowNode>) {
  const flow = useReactFlow();
  const tools = useBoardTools();
  const asset = useAsset(data.src);
  const player = useRef<HTMLVideoElement>(null);
  const [busy, setBusy] = useState(false);
  const url = asset !== null && 'url' in asset ? asset.url : '';
  const duration = player.current?.duration ?? 0;
  const span = spanOf(data.trim, Number.isFinite(duration) ? duration : 0);

  const setTrim = (next: Trim | undefined): void => {
    flow.updateNode(id, (node) => {
      const rest: Record<string, unknown> = { ...node.data };
      if (next === undefined) delete rest['trim'];
      else rest['trim'] = next;
      return { data: rest };
    });
  };

  const now = (): number => player.current?.currentTime ?? 0;

  const capture = async (): Promise<void> => {
    if (url === '' || busy) return;
    setBusy(true);
    try {
      const time = now();
      const frame = await grabFrame(url, time);
      const stem =
        data.src
          .split('/')
          .pop()
          ?.replace(/\.[^.]+$/u, '') ?? '视频';
      const [saved] = await tools.putFiles([
        { fileName: `${stem}-${clockOf(time).replace(':', '分')}秒.png`, base64: frame.base64 },
      ]);
      if (saved === undefined) throw new Error('截下来的画面没存上');
      const frameWidth = DEFAULT_SIZE.image.width;
      const imageId = newId('image');
      tools.addBlocks(
        [
          {
            id: imageId,
            type: 'image',
            position: {
              x: positionAbsoluteX + (width ?? DEFAULT_SIZE.video.width) + 40,
              y: positionAbsoluteY,
            },
            width: frameWidth,
            height: Math.round((frameWidth * frame.height) / Math.max(1, frame.width)),
            data: { src: saved.src },
          },
        ],
        [{ id: newId('e'), source: id, target: imageId }],
      );
      tools.notify(`截下了 ${clockOf(time)} 的画面，放在右边`, 'ok');
    } catch (error: unknown) {
      tools.notify(`没截成：${error instanceof Error ? error.message : '再试一次'}`, 'warn');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="cv-node cv-video"
      data-selected={selected ? 'true' : 'false'}
      data-starred={data.starred === true ? 'true' : undefined}
    >
      <NodeToolbar isVisible={selected && url !== ''} position={Position.Top}>
        <div className="cv-node-tools" role="toolbar" aria-label="视频块">
          <button type="button" className="btn" disabled={busy} onClick={() => void capture()}>
            {busy ? '正在截…' : '截帧'}
          </button>
          <button
            type="button"
            className="btn"
            onClick={() =>
              setTrim({
                start: now(),
                ...(data.trim?.end === undefined || data.trim.end <= now()
                  ? {}
                  : { end: data.trim.end }),
              })
            }
          >
            从这里开始
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              const start = data.trim?.start ?? 0;
              if (now() > start) setTrim({ start, end: now() });
              else tools.notify('结束要在开始之后，先把画面拖到开始后面', 'warn');
            }}
          >
            到这里结束
          </button>
          <button
            type="button"
            className="btn"
            disabled={data.trim === undefined}
            onClick={() => setTrim(undefined)}
          >
            用整段
          </button>
          <BlockTools id={id} starred={data.starred === true} />
        </div>
      </NodeToolbar>
      <NodeResizer
        isVisible={selected}
        minWidth={160}
        minHeight={120}
        lineClassName="cv-resize-line"
        handleClassName="cv-resize-handle"
      />
      <Handle type="target" position={Position.Left} className="cv-port" />
      <div className="cv-node-head">
        视频
        {data.trim === undefined ? null : (
          <span className="cv-trim">
            只用 {clockOf(data.trim.start)} 到{' '}
            {data.trim.end === undefined ? '结尾' : clockOf(data.trim.end)}
          </span>
        )}
        {data.starred === true ? <span className="cv-star">已标星</span> : null}
      </div>
      <div className="cv-video-frame nodrag nowheel">
        {asset === null ? (
          <span className="cv-image-note">正在读视频…</span>
        ) : 'error' in asset ? (
          <span className="cv-image-note" role="alert">
            视频打不开：{asset.error}
          </span>
        ) : (
          <video
            ref={player}
            className="cv-video-player"
            src={asset.url}
            controls
            preload="metadata"
            aria-label="视频"
            onPlay={(event) => {
              if (event.currentTarget.currentTime < span.start)
                event.currentTarget.currentTime = span.start;
            }}
            onTimeUpdate={(event) => {
              const end = data.trim?.end;
              if (end !== undefined && event.currentTarget.currentTime >= end) {
                event.currentTarget.pause();
              }
            }}
          />
        )}
      </div>
      <Handle type="source" position={Position.Right} className="cv-port" />
    </div>
  );
}
