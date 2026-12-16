/**
 * 「画布」MCP 核心：手写 JSON-RPC 2.0 + 最小生命周期 + tools/list、tools/call，不依赖 MCP SDK。
 * 三个工具：列画布、读一张画布、按一串动作改一张画布。真正读写由画布插件做，这里只经注入的 send 转过去，
 * 单测不碰基座和真文件。
 */
import { MAX_ACTIONS } from '../server/agent.mjs';

export const SUPPORTED_PROTOCOL_VERSION = '2025-06-18';

const ACTION_OPS = Object.freeze([
  'add_text',
  'set_text',
  'move',
  'resize',
  'delete',
  'connect',
  'disconnect',
  'add_label',
  'set_crop',
]);

export const TOOLS = Object.freeze([
  {
    name: 'canvas_list',
    title: '列画布',
    description: '列出用户在风「画布」里的所有画布名字。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { title: '列画布', readOnlyHint: true, idempotentHint: true },
  },
  {
    name: 'canvas_read',
    title: '读画布',
    description:
      '读一张画布：每块的 id、种类（文字块、图片块、矢量块、视频块）、位置、大小、文字、素材的相对路径、' +
      '裁剪、图上的字，还有连线（从哪块到哪块）。用户在提示词里附的「画布块」就是这里的 id。',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string', description: '画布名字' } },
      required: ['name'],
      additionalProperties: false,
    },
    annotations: { title: '读画布', readOnlyHint: true, idempotentHint: true },
  },
  {
    name: 'canvas_edit',
    title: '改画布',
    description:
      `按顺序改一张画布，一次最多 ${MAX_ACTIONS} 步，每步回做成了没有。改动和用户手上的编辑排同一条队，` +
      '用户的画布会自己换成最新的。动作 op：add_text {text,x?,y?,width?,height?,near?}（near 写块 id 时放在它旁边并连一条线）；' +
      'set_text {id,text}；move {id,x,y}；resize {id,width,height}；delete {id}（连着它的线一起删）；' +
      'connect {from,to}；disconnect {edge} 或 {from,to}；' +
      'add_label {id,text,x,y,size?,color?}（往图片块上加字，x、y 是 0 到 1 的相对位置，size 是字高占图高的比例 0.02–0.5，color 写 #rrggbb）；' +
      'set_crop {id,x,y,width,height}（图片块裁剪，都按 0 到 1 的比例）。删块进不了回收站，用户能在画布里撤销。',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '画布名字' },
        create: { type: 'boolean', description: '画布还没有时先建一张，默认 false' },
        actions: {
          type: 'array',
          maxItems: MAX_ACTIONS,
          items: {
            type: 'object',
            properties: { op: { type: 'string', enum: ACTION_OPS } },
            required: ['op'],
          },
        },
      },
      required: ['name', 'actions'],
      additionalProperties: false,
    },
    annotations: { title: '改画布', readOnlyHint: false, destructiveHint: true },
  },
]);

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
export function checkArgs(name, args) {
  const tool = TOOLS.find((item) => item.name === name);
  if (tool === undefined) return `没有 ${name} 这个工具`;
  const allowed = Object.keys(tool.inputSchema.properties);
  for (const key of Object.keys(args)) {
    if (!allowed.includes(key)) {
      return allowed.length === 0
        ? `这个工具不要参数`
        : `认不得的字段 ${key}；只认 ${allowed.join('、')}`;
    }
  }
  if (name === 'canvas_list') return '';
  if (typeof args['name'] !== 'string' || args['name'].trim() === '') return 'name 要写画布名字';
  if (name === 'canvas_read') return '';
  if (args['create'] !== undefined && typeof args['create'] !== 'boolean') {
    return 'create 要写 true 或 false';
  }
  if (!Array.isArray(args['actions']) || args['actions'].length === 0) {
    return 'actions 要写成一串动作，至少一步';
  }
  if (args['actions'].length > MAX_ACTIONS) return `一次最多 ${MAX_ACTIONS} 步，拆成几次改`;
  for (const [index, action] of args['actions'].entries()) {
    if (!isRecord(action) || !ACTION_OPS.includes(action['op'])) {
      return `第 ${index + 1} 步的 op 认不得；只认 ${ACTION_OPS.join('、')}`;
    }
  }
  return '';
}

/**
 * 建一个画布 MCP 服务：send(op, args) 把命令交给画布插件，回 {ok, ...}；连不上就抛错。
 */
export function createCanvasMcp({ send }) {
  let initialized = false;

  async function call(name, args) {
    if (name === 'canvas_list') {
      const result = await send('canvas.agentRead', {});
      return result.ok ? { 画布: result.canvases ?? [] } : null;
    }
    if (name === 'canvas_read') {
      const result = await send('canvas.agentRead', { name: args['name'].trim() });
      if (!result.ok) return { error: result.error ?? '没读到这张画布' };
      return result.view;
    }
    const result = await send('canvas.agentEdit', {
      name: args['name'].trim(),
      create: args['create'] === true,
      actions: args['actions'],
    });
    if (!result.ok) return { error: result.error ?? '没改成' };
    return { 每一步: result.results ?? [] };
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
        serverInfo: { name: 'feng-canvas', version: '0.0.0' },
        instructions:
          '读、改用户在风「画布」里的画布。用户提示词里附了「画布块」时，先用 canvas_read 看那几块再动手。',
      });
    }
    if (method === 'ping') return ok(id, {});
    if (!initialized) {
      return fail(id, -32600, '未初始化：先发 initialize 与 notifications/initialized');
    }
    if (method === 'tools/list') return ok(id, { tools: TOOLS });
    if (method === 'tools/call') {
      const name = params['name'];
      if (typeof name !== 'string' || !TOOLS.some((tool) => tool.name === name)) {
        return fail(id, -32602, `未知工具：${String(name)}`);
      }
      const args = isRecord(params['arguments']) ? params['arguments'] : {};
      const problem = checkArgs(name, args);
      if (problem !== '') return ok(id, toolResult({ error: `参数不对：${problem}` }, true));
      try {
        const value = await call(name, args);
        if (value === null) return ok(id, toolResult({ error: '没读到画布清单' }, true));
        return ok(id, toolResult(value, isRecord(value) && 'error' in value));
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        return ok(id, toolResult({ error: `连不上风的画布：${reason}` }, true));
      }
    }
    return fail(id, -32601, `Method not found: ${method}`);
  }

  return { handleMessage };
}
