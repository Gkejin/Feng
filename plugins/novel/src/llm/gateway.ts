/**
 * 经风的「模型服务」调模型。
 *
 * 风的规矩：接口地址、密钥都由用户在风的设置 → 模型服务里配，密钥由外壳加密保存，插件拿不到明文。
 * 插件只说“用哪项服务（编号）、哪个模型”，请求体交给本体代发（askHost 的 modelServicesCall），
 * 本体补上地址和鉴权头，回包只给状态码和内容。
 *
 * 本体代发目前不能流式、单次最多等 30 秒（apps/shell/src/host-bridge.ts 的 MODEL_SERVICES_CALL_TIMEOUT_MS），
 * 所以这条路的客户端带上 segmentWords，长场景由 service 分几段接着写。
 * 本机或局域网的免密服务（没有密钥）按风的做法由插件自己直连，可以流式，不分段。
 */
import { stripThink } from '../core/json.ts';
import type { ChatMessage, LlmProfile, ModelServiceInfo, ModelServiceType } from '../core/types.ts';

export type { ModelServiceInfo, ModelServiceType } from '../core/types.ts';
import { makeEstimator } from '../core/tokens.ts';
import { OpenAiClient } from './openai.ts';
import {
  LlmError,
  type ChatRequest,
  type ChatResult,
  type LlmClient,
  type LlmErrorKind,
  type Usage,
} from './types.ts';

export type ModelCallPath = '/chat/completions' | '/messages';

export type HostCallResult =
  { ok: true; status: number; body: unknown } | { ok: false; reason: string };

export interface ModelGateway {
  /** 现在风里配了哪些模型服务。 */
  services(): Promise<ModelServiceInfo[]>;
  /** 请本体代发一次模型请求。 */
  hostCall(
    serviceId: string,
    path: ModelCallPath,
    body: Record<string, unknown>,
  ): Promise<HostCallResult>;
  /** 免密服务直连用；不给就一律走本体代发。 */
  fetch?: typeof fetch;
}

/** 本体单次代发的时限；接近这个时长失败多半是超时，不是网络问题。 */
export const HOST_CALL_LIMIT_MS = 30_000;

export interface HostCallClientOptions {
  profile: LlmProfile;
  service: ModelServiceInfo;
  gateway: ModelGateway;
  maxRetries?: number;
  sleep?: (ms: number) => Promise<void>;
  clock?: () => number;
}

/** 经本体代发的客户端：一次拿到整段回话，不能流式。 */
export class HostCallClient implements LlmClient {
  readonly segmentWords: number;
  private readonly o: Required<HostCallClientOptions>;

  constructor(opts: HostCallClientOptions) {
    if (!opts.profile.model.trim()) throw new LlmError('config', { detail: '缺少模型名' });
    this.o = {
      maxRetries: 2,
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      clock: () => Date.now(),
      ...opts,
    };
    this.segmentWords = Math.max(200, opts.profile.segmentWords || 800);
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    const fallbacks: ChatResult['fallbacks'] = [];
    let json = !!req.json && this.o.profile.jsonMode && this.o.service.type === 'openai-compatible';
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await this.once(req, json);
        return { ...res, fallbacks };
      } catch (e) {
        const err = e instanceof LlmError ? e : new LlmError('network', { detail: String(e) });
        if (err.kind === 'bad_request' && json) {
          // 有的服务商不认 response_format，去掉再试一次。
          json = false;
          fallbacks.push('json_mode');
          continue;
        }
        if (
          attempt < this.o.maxRetries &&
          (err.kind === 'rate_limit' || err.kind === 'server') &&
          !req.signal?.aborted
        ) {
          await this.o.sleep(1500 * 2 ** attempt);
          continue;
        }
        throw err;
      }
    }
  }

  private body(
    req: ChatRequest,
    json: boolean,
  ): { path: ModelCallPath; body: Record<string, unknown> } {
    const p = this.o.profile;
    const maxTokens = req.maxTokens ?? p.maxTokens;
    const temperature = req.temperature ?? p.temperature;
    const topP = req.topP !== undefined ? req.topP : p.topP;
    if (this.o.service.type === 'anthropic') {
      const { system, messages } = toAnthropic(req.messages);
      return {
        path: '/messages',
        body: {
          ...p.extraBody,
          model: p.model,
          max_tokens: maxTokens,
          // Anthropic 的 temperature 只到 1。
          temperature: Math.min(1, Math.max(0, temperature)),
          ...(topP !== null && topP !== undefined ? { top_p: topP } : {}),
          ...(system ? { system } : {}),
          messages,
        },
      };
    }
    return {
      path: '/chat/completions',
      body: {
        ...p.extraBody,
        model: p.model,
        messages: req.messages,
        max_tokens: maxTokens,
        temperature,
        ...(topP !== null && topP !== undefined ? { top_p: topP } : {}),
        ...(json ? { response_format: { type: 'json_object' } } : {}),
      },
    };
  }

  private async once(req: ChatRequest, json: boolean): Promise<Omit<ChatResult, 'fallbacks'>> {
    if (req.signal?.aborted) throw new LlmError('aborted');
    const { path, body } = this.body(req, json);
    const started = this.o.clock();
    // 本体代发收不回来；用户点停止时这边先放手，回话到了也不要了。
    const call = this.o.gateway.hostCall(this.o.service.id, path, body);
    const result = await raceAbort(call, req.signal);
    if (!result.ok) throw this.errorOf(result.reason, this.o.clock() - started);
    const parsed = parseReply(result.body, this.o.service.type);
    const text = stripThink(parsed.text);
    if (!text) {
      if (parsed.finishReason === 'length')
        throw new LlmError('empty', {
          detail: '输出上限被思考内容用完了，可以在模型设置里调高输出上限',
        });
      throw new LlmError('empty');
    }
    req.onDelta?.(text);
    return {
      text,
      usage: parsed.usage ?? this.estimate(req.messages, text),
      finishReason: parsed.finishReason,
      model: parsed.model || this.o.profile.model,
    };
  }

  private estimate(messages: ChatMessage[], text: string): Usage {
    const est = makeEstimator(this.o.profile.tokenRatio);
    return {
      inputTokens: messages.reduce((n, m) => n + est(m.content) + 4, 0),
      outputTokens: est(text),
      cachedTokens: 0,
      estimated: true,
    };
  }

  private errorOf(reason: string, elapsedMs: number): LlmError {
    const status = /返回了\s*(\d{3})/u.exec(reason)?.[1];
    if (status)
      return new LlmError(kindOfStatus(Number(status)), { status: Number(status), detail: reason });
    if (reason.includes('密钥'))
      return new LlmError('auth', { detail: `${reason}（到风的设置 → 模型服务里处理）` });
    if (/只许请求|请求内容不对|找不到|没有这个服务|关了/u.test(reason))
      return new LlmError('config', { detail: reason });
    if (elapsedMs >= HOST_CALL_LIMIT_MS - 2000) {
      return new LlmError('timeout', {
        detail: '风代发模型请求单次最多等 30 秒，这次没等到回话。可以在模型设置里调小“每段字数”',
      });
    }
    if (reason.includes('超时')) return new LlmError('timeout', { detail: reason });
    return new LlmError('network', { detail: reason });
  }
}

function raceAbort<T>(p: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return p;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new LlmError('aborted'));
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener('abort', onAbort);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

function kindOfStatus(status: number): LlmErrorKind {
  if (status === 401 || status === 403) return 'auth';
  if (status === 404) return 'not_found';
  if (status === 408) return 'timeout';
  if (status === 429) return 'rate_limit';
  if (status >= 500) return 'server';
  return 'bad_request';
}

/** OpenAI 格式的消息转成 Anthropic 的：system 单独放，相邻同角色合并，第一条必须是 user。 */
export function toAnthropic(messages: ChatMessage[]): {
  system: string;
  messages: { role: 'user' | 'assistant'; content: string }[];
} {
  const system = messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n');
  const out: { role: 'user' | 'assistant'; content: string }[] = [];
  for (const m of messages) {
    if (m.role === 'system') continue;
    const last = out[out.length - 1];
    if (last?.role === m.role) last.content += `\n\n${m.content}`;
    else out.push({ role: m.role, content: m.content });
  }
  if (!out.length || out[0]!.role !== 'user') out.unshift({ role: 'user', content: '请开始。' });
  return { system, messages: out };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** 从回包里取正文、用量和结束原因。两家格式都认，思考块不当正文。 */
export function parseReply(
  body: unknown,
  type: ModelServiceType,
): { text: string; usage: Usage | null; finishReason: string | null; model: string } {
  if (!isRecord(body)) return { text: '', usage: null, finishReason: null, model: '' };
  const model = typeof body['model'] === 'string' ? body['model'] : '';
  if (type === 'anthropic' || Array.isArray(body['content'])) {
    const blocks = Array.isArray(body['content']) ? body['content'] : [];
    const text = blocks
      .filter(
        (b): b is Record<string, unknown> =>
          isRecord(b) && b['type'] === 'text' && typeof b['text'] === 'string',
      )
      .map((b) => b['text'] as string)
      .join('');
    const u = isRecord(body['usage']) ? body['usage'] : null;
    const input = num(u?.['input_tokens']);
    const usage: Usage | null =
      input === null
        ? null
        : {
            inputTokens:
              input +
              (num(u?.['cache_read_input_tokens']) ?? 0) +
              (num(u?.['cache_creation_input_tokens']) ?? 0),
            outputTokens: num(u?.['output_tokens']) ?? 0,
            cachedTokens: num(u?.['cache_read_input_tokens']) ?? 0,
            estimated: false,
          };
    const stop = typeof body['stop_reason'] === 'string' ? body['stop_reason'] : null;
    return {
      text,
      usage,
      finishReason: stop === 'max_tokens' ? 'length' : stop === 'end_turn' ? 'stop' : stop,
      model,
    };
  }
  const choices = Array.isArray(body['choices']) ? body['choices'] : [];
  const first = isRecord(choices[0]) ? choices[0] : null;
  const message = first && isRecord(first['message']) ? first['message'] : null;
  let text = '';
  const content = message?.['content'];
  if (typeof content === 'string') text = content;
  else if (Array.isArray(content)) {
    text = content
      .filter(
        (c): c is Record<string, unknown> =>
          isRecord(c) &&
          typeof c['text'] === 'string' &&
          c['type'] !== 'thinking' &&
          c['type'] !== 'reasoning',
      )
      .map((c) => c['text'] as string)
      .join('');
  }
  const u = isRecord(body['usage']) ? body['usage'] : null;
  const prompt = num(u?.['prompt_tokens']);
  const details = u && isRecord(u['prompt_tokens_details']) ? u['prompt_tokens_details'] : null;
  const usage: Usage | null =
    prompt === null
      ? null
      : {
          inputTokens: prompt,
          outputTokens: num(u?.['completion_tokens']) ?? 0,
          cachedTokens: num(details?.['cached_tokens']) ?? num(u?.['prompt_cache_hit_tokens']) ?? 0,
          estimated: false,
        };
  const finishReason =
    first && typeof first['finish_reason'] === 'string' ? first['finish_reason'] : null;
  return { text, usage, finishReason, model };
}

/**
 * 默认的客户端选择：
 * - 免密的 OpenAI 兼容服务且有 fetch：插件直连，能流式，不分段；
 * - 其余（带密钥的、Anthropic）：经本体代发。
 */
export function defaultLlmFactory(gateway: ModelGateway) {
  return (profile: LlmProfile, service: ModelServiceInfo): LlmClient => {
    if (
      service.keyless &&
      service.type === 'openai-compatible' &&
      gateway.fetch &&
      service.baseUrl
    ) {
      return new OpenAiClient({
        baseUrl: service.baseUrl,
        apiKey: '',
        model: profile.model,
        temperature: profile.temperature,
        topP: profile.topP,
        maxTokens: profile.maxTokens,
        jsonMode: profile.jsonMode,
        extraBody: profile.extraBody,
        tokenRatio: profile.tokenRatio,
        fetch: gateway.fetch,
      });
    }
    return new HostCallClient({ profile, service, gateway });
  };
}
