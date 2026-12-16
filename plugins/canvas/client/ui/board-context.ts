/**
 * 画板给块用的几件事：把新素材交外壳落盘、在画板上加块和连线、在工具条下面说一句。
 * 块（图片、矢量、视频）里的按钮经这里改画板，不各自去碰后端。
 */
import { createContext, useContext } from 'react';
import type { Placed } from './layout';

export interface PutFile {
  readonly src: string;
  readonly width?: number;
  readonly height?: number;
}

export interface BoardTools {
  /** 新素材落进这张画布的「素材/」；回放好的那几份，没放好的抛错，错误里写原因。 */
  readonly putFiles: (files: readonly { fileName: string; base64: string }[]) => Promise<PutFile[]>;
  /** 加几块（选中它们，别的取消选中），连线可选。 */
  readonly addBlocks: (
    blocks: readonly Placed[],
    edges?: readonly { id: string; source: string; target: string }[],
  ) => void;
  readonly notify: (text: string, tone: 'ok' | 'warn') => void;
}

export const BoardToolsContext = createContext<BoardTools | null>(null);

export function useBoardTools(): BoardTools {
  const tools = useContext(BoardToolsContext);
  if (tools === null) throw new Error('画布显示出错，关掉画布再打开');
  return tools;
}
