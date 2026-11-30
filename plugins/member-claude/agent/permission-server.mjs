/**
 * 风给官方 claude 的审批工具：一个只在本机 127.0.0.1 上听的 MCP 服务（HTTP 传输），只有一个工具 approve。
 * claude 用 --permission-prompt-tool 指到它：要动手前调它，它把这一步交给风问用户，按用户的决定回
 * { behavior: 'allow', updatedInput } 或 { behavior: 'deny', message }（官方开发包类型 PermissionResult）。
 *
 * 地址里带一段随机字符，别的程序猜不到；每个会话一条路径，回答只给对应的会话。
 * 等用户批的时候请求一直挂着，不设超时：人可能隔很久才回来。
 */
import { Buffer } from 'node:buffer';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { PERMISSION_TOOL } from './stream-json.mjs';

const MAX_BODY_BYTES = 1024 * 1024;
const LATEST_PROTOCOL = '2025-06-18';

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const TOOL = {
  name: PERMISSION_TOOL,
  description: '风的审批：要动手的这一步交给用户批，批了才做。',
  inputSchema: {
    type: 'object',
    properties: {
      tool_name: { type: 'string', description: '要用的工具' },
      input: { type: 'object', description: '这一步的参数' },
      tool_use_id: { type: 'string', description: '这一步的编号' },
    },
    required: ['tool_name', 'input'],
  },
};

function reply(response, status, body) {
  if (body === undefined) {
    response.writeHead(status);
    response.end();
    return;
  }
  const text = JSON.stringify(body);
  response.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(text),
  });
  response.end(text);
}

/**
 * ask(sessionId, { toolName, input, toolUseId }) 返回 PermissionResult；抛错按不允许处理。
 * 返回 { urlFor(sessionId), close() }。
 */
export async function startPermissionServer(ask) {
  const secret = randomBytes(16).toString('hex');
  const prefix = `/mcp/${secret}/`;

  async function handle(sessionId, message) {
    const id = message['id'];
    const method = typeof message['method'] === 'string' ? message['method'] : '';
    const params = isRecord(message['params']) ? message['params'] : {};
    if (id === undefined || id === null) return null;
    if (method === 'initialize') {
      const requested = params['protocolVersion'];
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: typeof requested === 'string' ? requested : LATEST_PROTOCOL,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'feng-permission', version: '0.0.0' },
        },
      };
    }
    if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };
    if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: [TOOL] } };
    if (method === 'tools/call') {
      if (params['name'] !== PERMISSION_TOOL) {
        return { jsonrpc: '2.0', id, error: { code: -32602, message: '没有这个工具' } };
      }
      const args = isRecord(params['arguments']) ? params['arguments'] : {};
      const input = isRecord(args['input'])
        ? args['input']
        : isRecord(args['tool_input'])
          ? args['tool_input']
          : {};
      let decision;
      try {
        decision = await ask(sessionId, {
          toolName: typeof args['tool_name'] === 'string' ? args['tool_name'] : '',
          input,
          toolUseId: typeof args['tool_use_id'] === 'string' ? args['tool_use_id'] : '',
        });
      } catch (error) {
        decision = {
          behavior: 'deny',
          message: `风没能问到用户：${error instanceof Error ? error.message : String(error)}`,
        };
      }
      return {
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify(decision) }] },
      };
    }
    return { jsonrpc: '2.0', id, error: { code: -32601, message: `未知方法：${method}` } };
  }

  const server = createServer((request, response) => {
    const url = request.url ?? '';
    if (!url.startsWith(prefix)) {
      reply(response, 404);
      return;
    }
    const sessionId = decodeURIComponent(url.slice(prefix.length).split('?')[0] ?? '');
    if (request.method === 'GET') {
      // 不开服务端推送流，按 MCP 的 HTTP 传输约定回 405。
      reply(response, 405);
      return;
    }
    if (request.method === 'DELETE') {
      reply(response, 200);
      return;
    }
    if (request.method !== 'POST') {
      reply(response, 405);
      return;
    }
    const chunks = [];
    let size = 0;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      let message;
      try {
        message = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        reply(response, 400, {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'JSON 格式不对' },
        });
        return;
      }
      if (!isRecord(message)) {
        reply(response, 400, {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32600, message: '一次只收一条消息' },
        });
        return;
      }
      void handle(sessionId, message).then(
        (answer) => (answer === null ? reply(response, 202) : reply(response, 200, answer)),
        () => reply(response, 500),
      );
    });
  });
  // 等用户批可能要很久：一次请求不设总时限，连接也不因空闲断开。
  server.requestTimeout = 0;
  server.timeout = 0;
  server.keepAliveTimeout = 0;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  const port = isRecord(address) ? Number(address['port']) : 0;
  return {
    urlFor(sessionId) {
      return `http://127.0.0.1:${port}${prefix}${encodeURIComponent(sessionId)}`;
    },
    close() {
      return new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      });
    },
  };
}
