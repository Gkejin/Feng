/**
 * OpenAI 兼容的 Chat Completions 客户端。
 * 市面上大多数服务商（OpenAI、DeepSeek、通义、Kimi、智谱、硅基流动、OpenRouter、本地 Ollama/LM Studio 等）
 * 都提供这个格式。在风里，这个客户端只用来直连本机或局域网的免密服务（能流式）；
 * 带密钥的服务一律经风本体代发，见 gateway.ts。
 *
 * 兼容性处理：
 * - 不认识 stream_options 或 response_format 的服务商返回 400 时，自动去掉再试，并在结果里告诉调用方。
 * - 忽略 reasoning_content，去掉正文里的 <think> 块。
 * - 429 / 5xx / 网络错误自动重试两次；已经开始输出后不重试，避免正文重复。
 */
import { stripThink } from '../core/json.ts';
import type { ChatMessage } from '../core/types.ts';
import { makeEstimator } from '../core/tokens.ts';
import { readSse } from './sse.ts';
import { ThinkFilter } from './think.ts';
import {
  LlmError,
  type ChatRequest,
  type ChatResult,
  type LlmClient,
  type Usage,
} from './types.ts';

export interface OpenAiClientOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature?: number;
  topP?: number | null;
  maxTokens?: number;
  jsonMode?: boolean;
  streamUsage?: boolean;
  extraHeaders?: Record<string, string>;
  extraBody?: Record<string, unknown>;
  fetch?: typeof fetch;
  maxRetries?: number;
  /** 等待响应头的超时。 */
  connectTimeoutMs?: number;
  /** 流式时两次数据之间的最长间隔。 */
  idleTimeoutMs?: number;
  /** 测试用：替换等待函数。 */
  sleep?: (ms: number) => Promise<void>;
  tokenRatio?: number;
}

export function chatCompletionsUrl(baseUrl: string): string {
  const b = baseUrl.trim().replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(b)) return b;
  return `${b}/chat/completions`;
}

interface Attempt {
  json: boolean;
  streamUsage: boolean;
}

export class OpenAiClient implements LlmClient {
  private readonly o: Required<Omit<OpenAiClientOptions, 'topP'>> & { topP: number | null };

  constructor(opts: OpenAiClientOptions) {
    if (!opts.baseUrl?.trim()) throw new LlmError('config', { detail: '缺少接口地址' });
    if (!opts.model?.trim()) throw new LlmError('config', { detail: '缺少模型名' });
    this.o = {
      temperature: 0.8,
      maxTokens: 4096,
      jsonMode: true,
      streamUsage: true,
      extraHeaders: {},
      extraBody: {},
      fetch: globalThis.fetch.bind(globalThis),
      maxRetries: 2,
      connectTimeoutMs: 60_000,
      idleTimeoutMs: 90_000,
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      tokenRatio: 1,
      ...opts,
      topP: opts.topP ?? null,
    };
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    const fallbacks: ChatResult['fallbacks'] = [];
    let attempt: Attempt = {
      json: !!req.json && this.o.jsonMode,
      streamUsage: !!req.onDelta && this.o.streamUsage,
    };
    let retries = 0;
    for (;;) {
      try {
        const r = await this.once(req, attempt);
        return { ...r, fallbacks };
      } catch (e) {
        const err = toLlmError(e, req.signal);
        if (err.kind === 'bad_request') {
          const d = err.detail.toLowerCase();
          // 服务商不认识可选参数：去掉再试一次。
          if (
            attempt.streamUsage &&
            (d.includes('stream_options') || d.includes('include_usage'))
          ) {
            attempt = { ...attempt, streamUsage: false };
            fallbacks.push('stream_usage');
            continue;
          }
          if (attempt.json && (d.includes('response_format') || d.includes('json'))) {
            attempt = { ...attempt, json: false };
            fallbacks.push('json_mode');
            continue;
          }
          if (attempt.json || attempt.streamUsage) {
            if (attempt.json) fallbacks.push('json_mode');
            if (attempt.streamUsage) fallbacks.push('stream_usage');
            attempt = { json: false, streamUsage: false };
            continue;
          }
        }
        if (err.retryable && !err.partial && retries < this.o.maxRetries && !req.signal?.aborted) {
          retries += 1;
          const wait = retryAfterMs(e) ?? (retries === 1 ? 1000 : 3000);
          await this.o.sleep(Math.min(wait, 20_000));
          continue;
        }
        throw err;
      }
    }
  }

  private body(req: ChatRequest, a: Attempt): Record<string, unknown> {
    const body: Record<string, unknown> = {
      ...this.o.extraBody,
      model: this.o.model,
      messages: req.messages.map((m: ChatMessage) => ({ role: m.role, content: m.content })),
      temperature: req.temperature ?? this.o.temperature,
      max_tokens: req.maxTokens ?? this.o.maxTokens,
      stream: !!req.onDelta,
    };
    const topP = req.topP === undefined ? this.o.topP : req.topP;
    if (topP !== null) body.top_p = topP;
    if (a.json) body.response_format = { type: 'json_object' };
    if (req.onDelta && a.streamUsage) body.stream_options = { include_usage: true };
    return body;
  }

  private async once(req: ChatRequest, a: Attempt): Promise<Omit<ChatResult, 'fallbacks'>> {
    const ctl = new AbortController();
    const onAbort = () => ctl.abort(new LlmError('aborted'));
    if (req.signal?.aborted) throw new LlmError('aborted');
    req.signal?.addEventListener('abort', onAbort, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = (ms: number) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => ctl.abort(new LlmError('timeout')), ms);
    };
    arm(this.o.connectTimeoutMs);
    try {
      let res: Response;
      try {
        res = await this.o.fetch(chatCompletionsUrl(this.o.baseUrl), {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: req.onDelta ? 'text/event-stream' : 'application/json',
            ...this.o.extraHeaders,
            authorization: `Bearer ${this.o.apiKey}`,
          },
          body: JSON.stringify(this.body(req, a)),
          signal: ctl.signal,
        });
      } catch (e) {
        throw toLlmError(ctl.signal.reason ?? e, req.signal);
      }
      if (!res.ok) {
        const text = redact(await res.text().catch(() => ''), this.o.apiKey);
        const err = new LlmError(kindOfStatus(res.status), {
          status: res.status,
          detail: errorDetail(text),
        });
        (err as LlmError & { retryAfter?: string | null }).retryAfter =
          res.headers.get('retry-after');
        throw err;
      }
      if (req.onDelta) return await this.readStream(res, req, ctl, arm);
      const json = (await res.json()) as OpenAiResponse;
      const raw = json.choices?.[0]?.message?.content ?? '';
      const text = stripThink(typeof raw === 'string' ? raw : '');
      if (!text) throw new LlmError('empty');
      return {
        text,
        usage: this.usageOf(json.usage, req.messages, text),
        finishReason: json.choices?.[0]?.finish_reason ?? null,
        model: json.model ?? this.o.model,
      };
    } finally {
      if (timer) clearTimeout(timer);
      req.signal?.removeEventListener('abort', onAbort);
    }
  }

  private async readStream(
    res: Response,
    req: ChatRequest,
    ctl: AbortController,
    arm: (ms: number) => void,
  ): Promise<Omit<ChatResult, 'fallbacks'>> {
    if (!res.body) throw new LlmError('empty');
    const filter = new ThinkFilter();
    let raw = '';
    let shown = '';
    let usage: OpenAiUsage | undefined;
    let finish: string | null = null;
    let model = this.o.model;
    arm(this.o.idleTimeoutMs);
    try {
      for await (const data of readSse(res.body, () => arm(this.o.idleTimeoutMs), ctl.signal)) {
        if (data.trim() === '[DONE]') break;
        let chunk: OpenAiChunk;
        try {
          chunk = JSON.parse(data) as OpenAiChunk;
        } catch {
          continue;
        }
        if (chunk.error)
          throw new LlmError('server', {
            detail: errorDetail(JSON.stringify(chunk.error)),
            partial: shown,
          });
        if (chunk.model) model = chunk.model;
        if (chunk.usage) usage = chunk.usage;
        const choice = chunk.choices?.[0];
        if (choice?.finish_reason) finish = choice.finish_reason;
        const delta = choice?.delta?.content;
        if (typeof delta === 'string' && delta) {
          raw += delta;
          const visible = filter.push(delta);
          if (visible) {
            shown += visible;
            req.onDelta!(visible);
          }
        }
      }
    } catch (e) {
      const err = toLlmError(ctl.signal.reason ?? e, req.signal);
      throw new LlmError(err.kind, {
        status: err.status,
        detail: err.detail,
        partial: stripThink(raw) || shown,
      });
    }
    const tail = filter.flush();
    if (tail) {
      shown += tail;
      req.onDelta!(tail);
    }
    const text = stripThink(raw);
    if (!text) throw new LlmError('empty');
    return { text, usage: this.usageOf(usage, req.messages, text), finishReason: finish, model };
  }

  private usageOf(u: OpenAiUsage | undefined, messages: ChatMessage[], text: string): Usage {
    if (u && typeof u.prompt_tokens === 'number') {
      const cached = u.prompt_tokens_details?.cached_tokens ?? u.prompt_cache_hit_tokens ?? 0;
      return {
        inputTokens: u.prompt_tokens,
        outputTokens: u.completion_tokens ?? 0,
        cachedTokens: cached,
        estimated: false,
      };
    }
    const est = makeEstimator(this.o.tokenRatio);
    return {
      inputTokens: messages.reduce((n, m) => n + est(m.content) + 4, 0),
      outputTokens: est(text),
      cachedTokens: 0,
      estimated: true,
    };
  }
}

interface OpenAiUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number };
  prompt_cache_hit_tokens?: number;
}
interface OpenAiResponse {
  model?: string;
  choices?: { message?: { content?: unknown }; finish_reason?: string | null }[];
  usage?: OpenAiUsage;
}
interface OpenAiChunk {
  model?: string;
  choices?: {
    delta?: { content?: string | null; reasoning_content?: string | null };
    finish_reason?: string | null;
  }[];
  usage?: OpenAiUsage;
  error?: unknown;
}

function kindOfStatus(status: number): LlmError['kind'] {
  if (status === 401 || status === 403) return 'auth';
  if (status === 404) return 'not_found';
  if (status === 408) return 'timeout';
  if (status === 429) return 'rate_limit';
  if (status >= 500) return 'server';
  return 'bad_request';
}

function errorDetail(text: string): string {
  try {
    const j = JSON.parse(text) as { error?: { message?: string } | string; message?: string };
    if (typeof j.error === 'string') return j.error;
    return j.error?.message ?? j.message ?? text.slice(0, 300);
  } catch {
    return text.slice(0, 300);
  }
}

/** 防止服务商把 Key 原样回显到错误信息里。 */
export function redact(text: string, key: string): string {
  if (!key || key.length < 6) return text;
  return text.split(key).join('***');
}

function retryAfterMs(e: unknown): number | null {
  const v = (e as { retryAfter?: string | null }).retryAfter;
  if (!v) return null;
  const s = Number(v);
  if (Number.isFinite(s)) return s * 1000;
  const t = Date.parse(v);
  return Number.isFinite(t) ? Math.max(0, t - Date.now()) : null;
}

function toLlmError(e: unknown, signal?: AbortSignal): LlmError {
  if (e instanceof LlmError) return e;
  if (signal?.aborted) return new LlmError('aborted');
  const name = (e as { name?: string })?.name;
  if (name === 'AbortError') return new LlmError('aborted');
  if (name === 'TimeoutError') return new LlmError('timeout');
  return new LlmError('network', { detail: e instanceof Error ? e.message : String(e) });
}
