import { NovelStore } from '../src/store/store.ts';
import type { ChatRequest, ChatResult, LlmClient } from '../src/llm/types.ts';
import { LlmError } from '../src/llm/types.ts';
import type { HostCallResult, ModelCallPath, ModelGateway } from '../src/llm/gateway.ts';
import type { ModelServiceInfo } from '../src/core/types.ts';

export function service(over: Partial<ModelServiceInfo> = {}): ModelServiceInfo {
  return {
    id: 'svc',
    name: '测试服务',
    type: 'openai-compatible',
    baseUrl: 'https://api.example.com/v1',
    models: ['m1'],
    enabled: true,
    keyless: false,
    keyState: 'set',
    ...over,
  };
}

/** 假的风模型服务：服务清单可改，代发请求按脚本回。 */
export class FakeGateway implements ModelGateway {
  list: ModelServiceInfo[];
  readonly calls: { serviceId: string; path: ModelCallPath; body: Record<string, unknown> }[] = [];
  replies: (HostCallResult | (() => Promise<HostCallResult>))[] = [];
  fetch?: typeof fetch;
  constructor(list: ModelServiceInfo[] = [service()]) {
    this.list = list;
  }
  services() {
    return Promise.resolve(this.list.map((s) => ({ ...s })));
  }
  async hostCall(
    serviceId: string,
    path: ModelCallPath,
    body: Record<string, unknown>,
  ): Promise<HostCallResult> {
    this.calls.push({ serviceId, path, body });
    const r = this.replies.shift();
    if (!r) return { ok: false, reason: '没有脚本' };
    return typeof r === 'function' ? r() : r;
  }
}

export function memStore() {
  let t = Date.parse('2026-12-12T00:00:00Z');
  let n = 0;
  return NovelStore.memory({
    now: () => new Date((t += 1000)).toISOString(),
    newId: () => `id${++n}`,
  });
}

export type Script =
  | string
  | {
      text: string;
      chunks?: string[];
      usage?: { inputTokens: number; outputTokens: number; cachedTokens?: number };
      error?: LlmError;
      abortAfter?: number;
    };

/** 按脚本回复的假模型。记录每次收到的请求。 */
export class FakeLlm implements LlmClient {
  readonly requests: ChatRequest[] = [];
  readonly segmentWords: number | undefined;
  private readonly script: Script[];
  constructor(script: Script[], segmentWords?: number) {
    this.script = script;
    this.segmentWords = segmentWords;
  }
  async chat(req: ChatRequest): Promise<ChatResult> {
    this.requests.push(req);
    const s = this.script.shift();
    if (s === undefined) throw new Error('FakeLlm: 脚本用完了');
    const item = typeof s === 'string' ? { text: s } : s;
    const chunks = item.chunks ?? (req.onDelta ? (item.text.match(/[\s\S]{1,5}/gu) ?? []) : []);
    let sent = '';
    for (const [i, c] of chunks.entries()) {
      if (req.signal?.aborted || (item.abortAfter !== undefined && i >= item.abortAfter)) {
        throw new LlmError('aborted', { partial: sent });
      }
      sent += c;
      req.onDelta?.(c);
      await Promise.resolve();
    }
    if (item.error)
      throw new LlmError(item.error.kind, { partial: sent, detail: item.error.detail });
    return {
      text: item.text,
      usage: {
        inputTokens: item.usage?.inputTokens ?? 1000,
        outputTokens: item.usage?.outputTokens ?? 500,
        cachedTokens: item.usage?.cachedTokens ?? 0,
        estimated: false,
      },
      finishReason: 'stop',
      model: 'fake-model',
      fallbacks: [],
    };
  }
}

/** 建一部带人物、两章、几场的小书。 */
export function seedNovel(store: NovelStore) {
  const novel = store.createNovel({
    title: '雾港',
    logline: '码头搬运工林舟要在三天内找到失踪的妹妹',
    styleGuide: '短句为主，少用形容词。',
    settings: { sceneTargetWords: 1000 },
  });
  const linzhou = store.createEntity(novel.id, {
    kind: 'character',
    name: '林舟',
    aliases: ['阿舟'],
    summary: '码头搬运工，寡言',
    voice: '说话短，爱用反问',
    importance: 'core',
  });
  const laozhou = store.createEntity(novel.id, {
    kind: 'character',
    name: '周老板',
    summary: '货栈老板',
    voice: '慢条斯理',
    importance: 'major',
  });
  const xiaoyu = store.createEntity(novel.id, {
    kind: 'character',
    name: '林小雨',
    summary: '林舟的妹妹',
    importance: 'major',
  });
  const dock = store.createEntity(novel.id, {
    kind: 'location',
    name: '七号码头',
    summary: '雾港最旧的码头',
  });
  store.createRule(novel.id, { text: '雾港没有电话，消息靠人传', hard: true });
  store.createRule(novel.id, { text: '夜里码头有巡警', hard: false });
  const ch1 = store.createChapter(novel.id, {
    title: '雾起',
    goal: '林舟发现妹妹失踪',
    summary: '林舟收工回家，发现小雨没回来，桌上留着半张船票。',
  });
  const ch2 = store.createChapter(novel.id, {
    title: '货栈',
    goal: '林舟去货栈打听',
    beats: '找周老板\n周老板说谎',
  });
  const s1 = store.createScene(ch1.id, {
    title: '收工',
    povId: linzhou.id,
    castIds: [linzhou.id],
    text: '林舟把最后一包货扛上岸。\n天黑了。他往家走。',
  });
  const s2 = store.createScene(ch2.id, {
    title: '问话',
    povId: linzhou.id,
    locationId: dock.id,
    castIds: [linzhou.id, laozhou.id],
    goal: '问出小雨的下落',
    conflict: '周老板不肯说',
    outcome: '林舟看见周老板袖口的船票',
  });
  return { novel, linzhou, laozhou, xiaoyu, dock, ch1, ch2, s1, s2 };
}
