export type AcpTrafficDirection = '发出' | '收到';

export type AcpTrafficKind = '请求' | '通知' | '响应' | '错误响应' | '无效';

export interface AcpTrafficFrame {
  readonly seq: number;
  readonly sessionId: string;
  readonly memberId: string;
  readonly direction: AcpTrafficDirection;
  readonly time: string;
  readonly kind: AcpTrafficKind;
  readonly id: string | number | null;
  readonly method: string | null;
  readonly bytes: number;
  readonly raw: string;
  readonly pairedWith: number | null;
  readonly errorCode?: number;
  readonly reason?: string;
}

export interface AcpTrafficReadOptions {
  readonly limit?: number;
  readonly kind?: string | readonly string[];
}

export interface AcpTrafficRecorder {
  record(
    sessionId: string,
    direction: AcpTrafficDirection | string,
    raw: string,
    meta?: { readonly memberId?: string },
  ): AcpTrafficFrame | null;
  listTraffic(sessionId: string, options?: AcpTrafficReadOptions): readonly AcpTrafficFrame[];
  clearTraffic(sessionId?: string): void;
  dispose(): void;
  size(): number;
}

export interface AcpTrafficRecorderOptions {
  readonly limit?: number;
  readonly now?: () => string;
  readonly onFrame?: (frame: AcpTrafficFrame) => void;
}

export declare const DEFAULT_TRAFFIC_LIMIT: number;

export declare function createTrafficRecorder(
  options?: AcpTrafficRecorderOptions,
): AcpTrafficRecorder;
