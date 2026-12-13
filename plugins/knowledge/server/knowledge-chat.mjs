/**
 * 知识库主力对话模型：解析 knowledge.chatModel、按需扩词、挑段重排、问答。
 * 只认设置里的服务编号/模型名或 'feng'（复用风当前模型），密钥只从外面注入，
 * 不发网络之外的请求、不碰文件；模型失败、超时一律回退，绝不把错误抛给搜索。
 */
import {
  KNOWLEDGE_CHAT_REUSE_FENG,
  normalizeBaseUrl,
  parseModelServices,
  resolveModelChoice,
} from '@feng/contracts';

/** 一次扩词、挑段或问答最多等这么久，超时就退回字面结果。 */
export const CHAT_TIMEOUT_MS = 30_000;
/** 扩词和挑段给的候选关键词条数。 */
export const EXPAND_MIN = 3;
export const EXPAND_MAX = 6;
/** 字面命中少于这个数才按需找对话模型补搜（smart 请求不受这个门槛限制）。 */
export const LITERAL_HIT_THRESHOLD = 3;
/** 回包 mode 的机器值；文案由知识库接口层翻译成中文。 */
export const MODE_LITERAL = 'literal';
export const MODE_CHAT = 'chat';
export const MODE_VECTOR = 'vector';
export const MODE_CHAT_VECTOR = 'chat+vector';

const EXPAND_INSTRUCTIONS =
  '你是检索助手。把用户的口语提问拆成 3 到 6 个互不相干的检索关键词，' +
  '每个都要是能在资料里直接找到的名词或短语，不要解释、不要编号、不要问句。只回 JSON 数组，例如 ["关键词一","关键词二"]。';
const RERANK_INSTRUCTIONS =
  '你是检索助手。下面每段资料前有编号，按和用户问题的相关程度挑出最相关的前几段，' +
  '按相关度从高到低只回这些编号组成的 JSON 数组，例如 [3,1]；一段都不相关就回 []。不要解释。';
const ANSWER_INSTRUCTIONS =
  '只按给出的资料回答用户的问题，回答里引到的地方标出段号；资料里没有就说没有，不要猜、不要用外部知识。';

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** 打码：把密钥原文换成星号，错误和发给界面的文字都不回显明文。 */
export function redactSecrets(value, secrets = []) {
  let result = typeof value === 'string' ? value : String(value ?? '');
  for (const secret of Array.isArray(secrets) ? secrets : []) {
    const raw = text(secret);
    if (raw.length >= 4 && result.includes(raw)) result = result.split(raw).join('***');
  }
  return result;
}

/**
 * 风当前模型的两种来路：基座的 fengLaunch（带明文密钥、只留内存），
 * 或数据文件夹「设置/风/设置.json」里的模型段。缺接口、地址或模型名都当没配。
 */
function parseFengConfig(value) {
  if (!isRecord(value)) return null;
  let api;
  let baseUrl;
  let model;
  let apiKey;
  if (isRecord(value['模型'])) {
    const fromFile = value['模型'];
    api = text(fromFile['接口']);
    baseUrl = text(fromFile['地址']);
    model = text(fromFile['模型名']);
    apiKey = typeof fromFile['密钥'] === 'string' ? fromFile['密钥'].trim() : '';
  } else {
    api = text(value['api']);
    baseUrl = text(value['baseUrl']);
    model = text(value['model']);
    apiKey = typeof value['apiKey'] === 'string' ? value['apiKey'].trim() : '';
  }
  if (api !== 'anthropic-messages' && api !== 'openai-completions') return null;
  if (baseUrl === '' || model === '') return null;
  return {
    api,
    baseUrl: normalizeBaseUrl(
      api === 'anthropic-messages' ? 'anthropic' : 'openai-compatible',
      baseUrl,
    ),
    model,
    apiKey,
    // 设置文件里带来的明文只给免密直发用；带密钥的服务只留服务编号，请求走外壳代发。
    secretRef: typeof value['secretRef'] === 'number' ? value['secretRef'] : 0,
    serviceId: typeof value['serviceId'] === 'string' ? value['serviceId'] : '',
  };
}

/**
 * 解析主力对话模型。空串是不启用；'feng' 复用风当前模型；
 * 其余按「服务编号/模型名」在模型服务清单里找，密钥编号交给外面解。
 */
export function resolveChatTarget(rawChoice, deps = {}) {
  const raw = text(rawChoice);
  if (raw === '') return null;
  if (raw === KNOWLEDGE_CHAT_REUSE_FENG) return parseFengConfig(deps.fengConfig);
  let services = Array.isArray(deps.services) ? deps.services : [];
  if (typeof deps.services === 'string') services = parseModelServices(deps.services).services;
  const chosen = resolveModelChoice(services, raw);
  if (chosen === null) return null;
  const type = chosen.service.type;
  return {
    api: type === 'anthropic' ? 'anthropic-messages' : 'openai-completions',
    baseUrl: normalizeBaseUrl(type, chosen.service.baseUrl),
    model: chosen.model,
    apiKey: '',
    secretRef: chosen.service.secretRef,
    // 带密钥的服务插件拿不到明文：只记服务编号，请求请外壳代发。
    serviceId: chosen.service.secretRef > 0 ? chosen.service.id : '',
  };
}

/** 两家的对话请求体各一份；请外壳代发时只交这一份，鉴权头由外壳补。 */
export function chatBody(target, instructions, userText) {
  if (target?.api === 'anthropic-messages') {
    return {
      model: target.model,
      max_tokens: 4096,
      system: instructions,
      messages: [{ role: 'user', content: userText }],
    };
  }
  return {
    model: target.model,
    max_tokens: 4096,
    messages: [
      { role: 'system', content: instructions },
      { role: 'user', content: userText },
    ],
  };
}

/** 两家的对话接口各拼一份请求；本机、局域网免密服务不带鉴权头。 */
export function chatRequest(target, instructions, userText) {
  const apiKey = text(target?.apiKey);
  if (target?.api === 'anthropic-messages') {
    return {
      url: target.baseUrl + '/v1/messages',
      headers: {
        'content-type': 'application/json',
        'anthropic-version': '2023-06-01',
        ...(apiKey === '' ? {} : { 'x-api-key': apiKey }),
      },
      body: JSON.stringify(chatBody(target, instructions, userText)),
    };
  }
  return {
    url: target.baseUrl + '/chat/completions',
    headers: {
      'content-type': 'application/json',
      ...(apiKey === '' ? {} : { Authorization: 'Bearer ' + apiKey }),
    },
    body: JSON.stringify(chatBody(target, instructions, userText)),
  };
}

/** 回包里所有内容块的类型：查解析失败时写进 modelError，不只写「回话里没有文字」。 */
export function chatBlockTypes(body) {
  if (!isRecord(body)) return '';
  if (Array.isArray(body['content'])) {
    return body['content'].map((item) => text(item?.['type']) || 'unknown').join(',');
  }
  const choices = body['choices'];
  if (Array.isArray(choices) && isRecord(choices[0]) && isRecord(choices[0]['message'])) {
    const content = choices[0]['message']['content'];
    if (Array.isArray(content)) {
      return content.map((item) => text(item?.['type']) || 'unknown').join(',');
    }
    return content === null || content === undefined ? '' : typeof content;
  }
  return '';
}

/**
 * 取回模型回的第一段正文，跳过思考块（不关思考，只是不当正文）。
 * Anthropic 的 content 块（thinking/text）、OpenAI 兼容的 choices 都认；
 * 考虑过「按 text 块原文返回」，但扩词那半仍要拿到纯正文，按原来的做法继续返回文字。
 */
export function chatTextFrom(body) {
  if (!isRecord(body)) return null;
  if (Array.isArray(body['content'])) {
    for (const item of body['content']) {
      if (isRecord(item) && item['type'] === 'text' && typeof item['text'] === 'string')
        return item['text'];
    }
    return null;
  }
  const choices = body['choices'];
  if (Array.isArray(choices) && isRecord(choices[0]) && isRecord(choices[0]['message'])) {
    const message = choices[0]['message'];
    if (typeof message['content'] === 'string') return message['content'];
    if (Array.isArray(message['content'])) {
      for (const item of message['content']) {
        if (isRecord(item) && typeof item['text'] === 'string' && item['type'] !== 'thinking')
          return item['text'];
      }
    }
  }
  return null;
}

/** 受控调用：带超时与打码；失败只回 null，回错因（HTTP 码、块类型、原文前 300 字）给 onFailure。不关任何模型的思考。 */
async function callChat(target, instructions, userText, options = {}) {
  const configFault = (reason) => {
    if (typeof options.onFailure === 'function') options.onFailure(reason);
    return null;
  };
  if (!isRecord(target) || text(target.baseUrl) === '' || text(target.model) === '')
    return configFault('模型服务没配齐：地址或模型名为空');
  // 失败原因经 onFailure 交给调用方：日志和回包里的说明要写清是 HTTP 几、请求怎么失败，
  // 只写「模型出错」查不出是没开服务、密钥不对还是回话不是数组（2026-12-10 实测日志只有这四个字）。
  const 报告失败 = (reason) => {
    if (typeof options.onFailure === 'function') options.onFailure(reason);
    return null;
  };
  const fetchImpl = typeof options.fetch === 'function' ? options.fetch : globalThis.fetch;
  if (typeof fetchImpl !== 'function') return configFault('本机没有可用的 fetch');
  const secrets = [target.apiKey];
  const scrub = (value) => redactSecrets(value, secrets);
  const timeoutMs =
    typeof options.timeoutMs === 'number' &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0
      ? options.timeoutMs
      : CHAT_TIMEOUT_MS;
  const controller = new globalThis.AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  // 外部信号（如整次搜索的模型预算）一到，这次请求一并中断。
  const external = options.signal;
  const onExternalAbort = () => controller.abort();
  if (external) {
    if (external.aborted) controller.abort();
    else external.addEventListener('abort', onExternalAbort, { once: true });
  }
  try {
    // 信号已经中断（外部预算用完或本机超时先到）：不必再发请求，直接回 null。
    if (controller.signal.aborted) return 报告失败('请求在发出前就被中断');
    const serviceId = typeof target.serviceId === 'string' ? target.serviceId : '';
    let body;
    if (serviceId !== '') {
      // 带密钥的服务插件拿不到明文：只交服务编号、接口路径和请求体，鉴权头由外壳补。
      if (typeof options.hostCall !== 'function') {
        return 报告失败('这个模型由风统一转发，风的转发服务还没接上');
      }
      // 交的是逻辑路径：Anthropic 的 /messages 由外壳按服务类型补成 /v1/messages
      // （设置里的地址已剥掉结尾 /v1），这里不自己拼 /v1，免得和外壳拼成两段。
      const outcome = await options.hostCall(
        serviceId,
        target.api === 'anthropic-messages' ? '/messages' : '/chat/completions',
        chatBody(target, instructions, scrub(userText)),
      );
      if (!isRecord(outcome) || outcome.ok !== true) {
        return 报告失败(
          '风的转发服务没有返回成功：' +
            (isRecord(outcome) && typeof outcome.reason === 'string' ? outcome.reason : '没有回话'),
        );
      }
      body = outcome.body;
    } else {
      const request = chatRequest(target, instructions, scrub(userText));
      const response = await fetchImpl(request.url, {
        method: 'POST',
        headers: request.headers,
        body: request.body,
        signal: controller.signal,
      });
      if (!response || response.ok !== true) {
        const status = typeof response?.status === 'number' ? response.status : 0;
        let detail = '';
        if (response && typeof response.text === 'function') {
          try {
            detail = '；回包：' + scrub(await response.text()).slice(0, 300);
          } catch {
            // 读错误回包失败不影响记状态码。
          }
        }
        return 报告失败((status > 0 ? 'HTTP ' + String(status) : '模型服务没有回话') + detail);
      }
      body = await response.json();
    }
    const reply = chatTextFrom(body);
    if (reply !== null) return scrub(reply);
    // 上游把令牌全花在思考上、还没出正文就截断时，写明是令牌用完，不再只说「没有文字」。
    // Anthropic 把截断原因放顶层 stop_reason=max_tokens，OpenAI 兼容接口放 choices[0].finish_reason=length；
    // 两种都认，令牌花在思考上被截断时才说得清是令牌用完。
    const choices = body?.['choices'];
    const stop =
      text(body?.['stop_reason']) ||
      text(body?.['finish_reason']) ||
      text(Array.isArray(choices) && isRecord(choices[0]) ? choices[0]['finish_reason'] : '');
    if (stop === 'max_tokens' || stop === 'length') {
      return 报告失败('思考用完了令牌上限（回话里没有文字，stop_reason=' + stop + '）');
    }
    const types = chatBlockTypes(body);
    const raw = scrub(JSON.stringify(body));
    return 报告失败(
      '回话里没有文字（返回里第一段类型：' +
        (types === '' ? '无内容块' : types) +
        '；原文：' +
        raw.slice(0, 300) +
        '）',
    );
  } catch (error) {
    return 报告失败(
      '请求失败：' + scrub(error instanceof Error ? error.message : String(error)).slice(0, 300),
    );
  } finally {
    globalThis.clearTimeout(timer);
    if (external && typeof external.removeEventListener === 'function') {
      external.removeEventListener('abort', onExternalAbort);
    }
  }
}

/** 从模型回话里抠出 JSON 数组；没写数组就按顿号、逗号、换行拆。 */
function listFrom(reply) {
  const raw = String(reply ?? '').trim();
  const start = raw.indexOf('[');
  const end = raw.lastIndexOf(']');
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(raw.slice(start, end + 1));
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // 后面按分隔符再试一次。
    }
  }
  const stripped = raw.replace(/^\s*[-*]\s*/gmu, '').replace(/\s+/gu, ' ');
  if (stripped === '') return [];
  return stripped
    .split(/[,，、\n]+/u)
    .map((part) => part.trim())
    .filter((part) => part !== '');
}

/** 口语提问拆成检索关键词；模型出错、超时、回得不是数组都回 null，调用方照字面结果走。 */
export async function expandQuery(question, target, options = {}) {
  const reply = await callChat(
    target,
    EXPAND_INSTRUCTIONS,
    '用户的问题：' + String(question ?? ''),
    options,
  );
  if (reply === null) return null;
  const terms = [];
  for (const item of listFrom(reply)) {
    const value = text(item);
    if (value === '' || terms.includes(value)) continue;
    terms.push(value.slice(0, 80));
    if (terms.length >= EXPAND_MAX) break;
  }
  if (terms.length === 0) {
    // 回话有字却拆不出词：不说一声就成了没头没尾的「模型出错」，查不出是哪一步。
    if (typeof options.onFailure === 'function') options.onFailure('扩词回话里没有能用的词');
    return null;
  }
  return terms;
}

/**
 * 挑最相关的前 N 段。失败、超时、编号不认都回原序，并标 ok:false；
 * 绝不因为模型抽风让搜索报错，也不会把密钥回给调用方。
 */
export async function rerankPassages(passages, question, target, options = {}) {
  const list = Array.isArray(passages) ? passages : [];
  const asked = Number(options.topN);
  const topN = Number.isFinite(asked) && asked > 0 ? Math.trunc(asked) : list.length;
  const fallback = list.slice(0, topN);
  if (list.length === 0) return { ok: false, passages: fallback };
  const secrets = [target?.apiKey];
  const lines = list
    .map(
      (passage, index) =>
        index + 1 + '. ' + redactSecrets(String(passage?.text ?? ''), secrets).slice(0, 400),
    )
    .join('\n');
  const reply = await callChat(
    target,
    RERANK_INSTRUCTIONS,
    '用户的问题：' +
      String(question ?? '') +
      '\n备选段落：\n' +
      lines +
      '\n只要前 ' +
      topN +
      ' 段的编号。',
    options,
  );
  if (reply === null) return { ok: false, passages: fallback };
  const picked = [];
  for (const item of listFrom(reply)) {
    const index = Number(String(item).replace(/[^0-9]/gu, ''));
    if (!Number.isInteger(index) || index < 1 || index > list.length || picked.includes(index))
      continue;
    picked.push(index);
    if (picked.length >= topN) break;
  }
  if (picked.length === 0) {
    return { ok: false, passages: fallback, reason: '回话里没有能用的段号' };
  }
  return { ok: true, passages: picked.map((index) => list[index - 1]) };
}

/** 问答与扩词、挑段用同一位模型；给它的原文由调用方先打码。 */
export async function answerQuestion(question, passages, target, options = {}) {
  if (!isRecord(target)) return { ok: false, answer: '', reason: '还没配知识库用的对话模型' };
  const list = Array.isArray(passages) ? passages : [];
  const context = list
    .map((passage, index) => '[' + (index + 1) + '] ' + String(passage?.text ?? ''))
    .join('\n\n');
  const reply = await callChat(
    target,
    ANSWER_INSTRUCTIONS,
    '用户的问题：' + String(question ?? '') + '\n\n资料段落：\n' + context,
    options,
  );
  if (reply === null) return { ok: false, answer: '', reason: '模型没回或超时，先看检索到的原文' };
  return { ok: true, answer: reply };
}
