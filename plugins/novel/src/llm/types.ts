import type { ChatMessage, LlmProfile } from '../core/types.ts';
import type { ModelServiceInfo } from './gateway.ts';

export interface ChatRequest {
  messages: ChatMessage[];
  temperature?: number;
  topP?: number | null;
  maxTokens?: number;
  /** 需要 JSON 输出。客户端会尽量请求 json_object，服务商不支持时自动退回普通文本。 */
  json?: boolean;
  signal?: AbortSignal;
  /** 传了就走流式，每收到一段正文回调一次（已去掉思考内容）。 */
  onDelta?: (text: string) => void;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  /** 服务商没返回用量时为 true，数字是本地估算的。 */
  estimated: boolean;
}

export interface ChatResult {
  text: string;
  usage: Usage;
  finishReason: string | null;
  model: string;
  /** 这次调用为了兼容服务商而关掉的可选参数，调用方可以据此更新配置。 */
  fallbacks: ('json_mode' | 'stream_usage')[];
}

export interface LlmClient {
  chat(req: ChatRequest): Promise<ChatResult>;
  /**
   * 一次能可靠写多少字。经风本体代发时不能流式、单次有时限，长场景要分段；
   * 不设表示不限（能流式的直连客户端）。
   */
  readonly segmentWords?: number;
}

/** 按模型配置和它对应的风模型服务造客户端；测试里换成假模型。 */
export type LlmFactory = (profile: LlmProfile, service: ModelServiceInfo) => LlmClient;

export type LlmErrorKind =
  | 'auth'
  | 'rate_limit'
  | 'server'
  | 'network'
  | 'bad_request'
  | 'not_found'
  | 'aborted'
  | 'timeout'
  | 'empty'
  | 'config';

const MESSAGES: Record<LlmErrorKind, string> = {
  auth: '密钥无效或没有权限，请到风的设置 → 模型服务里检查。',
  rate_limit: '请求太频繁或额度用完了，稍后再试，或检查账户余额。',
  server: '服务商那边出错了，稍后再试。',
  network: '连不上服务商，请检查网络或接口地址。',
  bad_request: '服务商拒绝了这次请求，可能是模型名或参数不对。',
  not_found: '接口地址或模型名不存在，请检查设置。',
  aborted: '已停止。',
  timeout: '服务商太久没有响应，已停止。',
  empty: '模型没有返回内容。',
  config: '模型配置不完整。',
};

export class LlmError extends Error {
  readonly kind: LlmErrorKind;
  readonly status: number | undefined;
  /** 服务商返回的原始错误（已截断，不含 Key）。 */
  readonly detail: string;
  /** 流式中途出错时已经收到的正文。 */
  readonly partial: string;
  constructor(
    kind: LlmErrorKind,
    opts: { status?: number; detail?: string; partial?: string } = {},
  ) {
    super(MESSAGES[kind] + (opts.detail ? `（${opts.detail.slice(0, 200)}）` : ''));
    this.name = 'LlmError';
    this.kind = kind;
    this.status = opts.status;
    this.detail = opts.detail ?? '';
    this.partial = opts.partial ?? '';
  }
  get retryable(): boolean {
    return (
      this.kind === 'rate_limit' ||
      this.kind === 'server' ||
      this.kind === 'network' ||
      this.kind === 'timeout'
    );
  }
}
