/**
 * 「查资源」MCP 核心：手写 JSON-RPC 2.0 + 最小生命周期 + tools/list、tools/call，不依赖 MCP SDK。
 * 只读：只有一个工具 query_resources（标题「查资源」），读用户数据文件夹里的「我的资源.json」，不改任何东西。
 * 读文件、算今天都由调用方注入，单测不碰真文件和真时钟。
 */
import { LIMITS, promoStateOf, queryResources, sortResources, lineOf } from '../server/model.mjs';
import { parseResources } from '../server/store.mjs';

export const SUPPORTED_PROTOCOL_VERSION = '2025-06-18';
export const TOOL_NAME = 'query_resources';
export const TOOL_TITLE = '查资源';

const STATUS_TEXT = Object.freeze({ active: '有效', expired: '已过期', paused: '暂停' });
const CYCLE_TEXT = Object.freeze({
  month: '月付',
  year: '年付',
  week: '周付',
  once: '一次性',
  other: '其他',
});
const DATE_KIND_TEXT = Object.freeze({ renew: '续费日', expire: '到期日' });

export const TOOL = Object.freeze({
  name: TOOL_NAME,
  title: TOOL_TITLE,
  description:
    '查用户自己记下的订阅和权益（「我的资源」）：每条有名称、套餐、价格、周期、续费或到期日、状态、' +
    '权益（是什么、额度、怎么用、哪些 AI 能用）、临时活动、来源和核对日期。派活或推荐工具前先查一下用户手上有什么。' +
    '只读，查不到不代表用户没有，只是没记。默认不含已过期的。',
  inputSchema: {
    type: 'object',
    properties: {
      keyword: {
        type: 'string',
        description: '在名称、套餐、来源、权益和活动里找这个词，不填就列全部',
      },
      ai: { type: 'string', description: '只看写了这个 AI 能用的权益，比如 Claude、Gemini' },
      includeExpired: { type: 'boolean', description: '带上已过期的，默认 false' },
    },
    additionalProperties: false,
  },
  annotations: { title: TOOL_TITLE, readOnlyHint: true, idempotentHint: true },
});

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fail(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

function ok(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function toolResult(value, isError = false) {
  return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }], isError };
}

/** 参数：多出来的字段和类型不对的当场回绝，写清该怎么写。 */
export function checkArgs(args) {
  for (const key of Object.keys(args)) {
    if (!(key in TOOL.inputSchema.properties)) {
      return `认不得的字段 ${key}；只认 keyword、ai、includeExpired`;
    }
  }
  for (const key of ['keyword', 'ai']) {
    if (args[key] !== undefined && typeof args[key] !== 'string') return `${key} 要写成文字`;
  }
  if (args['includeExpired'] !== undefined && typeof args['includeExpired'] !== 'boolean') {
    return 'includeExpired 要写 true 或 false';
  }
  return '';
}

/** 给 AI 看的一条：枚举换成中文，日子写清是续费还是到期，带上离今天几天和活动眼下怎样。 */
export function viewOf(resource, today) {
  return {
    名称: resource.name,
    套餐: resource.plan,
    价格: resource.price,
    周期: CYCLE_TEXT[resource.cycle] ?? '',
    [DATE_KIND_TEXT[resource.dateKind] ?? '续费日']: resource.date,
    离今天几天: resource.expiry.daysLeft,
    状态: STATUS_TEXT[resource.status] ?? '有效',
    权益: resource.benefits.map((benefit) => ({
      是什么: benefit.what,
      额度: benefit.quota,
      怎么用: benefit.howTo,
      哪些AI能用: benefit.aiUsers,
    })),
    临时活动: resource.promos.map((promo) => {
      const state = promoStateOf(promo, today);
      return {
        是什么: promo.what,
        开始: promo.start,
        结束: promo.untilStopped ? '到用户说停为止' : promo.end,
        眼下: { upcoming: '还没开始', ongoing: '进行中', ending: '快结束', ended: '已结束' }[
          state.kind
        ],
      };
    }),
    来源: resource.source,
    核对日期: resource.checkedOn,
  };
}

/**
 * 建一个只读 MCP 服务：readText() 回文件内容，文件不在回 null；today() 回本机今天 YYYY-MM-DD。
 */
export function createResourcesMcp({ readText, today }) {
  let initialized = false;

  async function query(args) {
    const text = await readText();
    if (text === null) {
      return {
        value: { 今天: today(), 条数: 0, 资源: [], 说明: '用户还没在「我的资源」里记任何东西' },
      };
    }
    let parsed;
    try {
      parsed = parseResources(text);
    } catch {
      return {
        value: { error: '「我的资源」文件读不懂，请用户打开风的「我的资源」页看一下' },
        isError: true,
      };
    }
    const day = today();
    const sorted = sortResources(parsed.resources, day);
    const found = queryResources(sorted, args);
    const keyword = lineOf(args['keyword'], 80);
    return {
      value: {
        今天: day,
        条数: found.length,
        资源: found.slice(0, LIMITS.resources).map((item) => viewOf(item, day)),
        说明:
          found.length === 0
            ? keyword === ''
              ? '没有符合条件的资源'
              : `没找到和「${keyword}」有关的资源；没记不代表用户没有`
            : '按到期远近排：最前的最快到期',
      },
    };
  }

  async function handleMessage(message) {
    if (!isRecord(message) || message['jsonrpc'] !== '2.0') {
      return fail(0, -32600, 'Invalid Request');
    }
    const id = message['id'];
    if (id === null) return fail(0, -32600, 'Invalid Request');
    const isNotification = id === undefined;
    const method = message['method'];
    if (typeof method !== 'string') {
      return isNotification ? null : fail(id ?? 0, -32600, 'Invalid Request');
    }
    const params = isRecord(message['params']) ? message['params'] : {};
    if (method === 'notifications/initialized') {
      initialized = true;
      return null;
    }
    if (isNotification) return null;
    if (method === 'initialize') {
      if (typeof params['protocolVersion'] !== 'string') return fail(id, -32602, 'Invalid params');
      return ok(id, {
        protocolVersion: SUPPORTED_PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'feng-my-resources', version: '0.0.0' },
        instructions:
          '只读查用户记下的订阅和权益（我的资源），派活或推荐前先查一下用户手上有什么。',
      });
    }
    if (method === 'ping') return ok(id, {});
    if (!initialized) {
      return fail(id, -32600, '未初始化：先发 initialize 与 notifications/initialized');
    }
    if (method === 'tools/list') return ok(id, { tools: [TOOL] });
    if (method === 'tools/call') {
      if (params['name'] !== TOOL_NAME) {
        return fail(id, -32602, `未知工具：${String(params['name'])}。只有 ${TOOL_NAME}`);
      }
      const args = isRecord(params['arguments']) ? params['arguments'] : {};
      const problem = checkArgs(args);
      if (problem !== '') return ok(id, toolResult({ error: `参数不对：${problem}` }, true));
      try {
        const { value, isError } = await query(args);
        return ok(id, toolResult(value, isError === true));
      } catch {
        return ok(id, toolResult({ error: '没读到「我的资源」，稍后再查' }, true));
      }
    }
    return fail(id, -32601, `Method not found: ${method}`);
  }

  return { handleMessage };
}
