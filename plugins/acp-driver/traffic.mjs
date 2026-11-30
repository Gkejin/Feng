/** M19 ACP 流量记录器：只做环形缓冲、JSON-RPC 2.0 分类与配对，不持有定时器或监听。 */
/* global TextEncoder */
import { redact } from '../../packages/redact/index.mjs';

export const DEFAULT_TRAFFIC_LIMIT = 500;

const INVALID_REASON = {
  parse: 'JSON 解析失败',
  structure: 'JSON-RPC 2.0 结构不合法',
};

function normalizeLimit(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_TRAFFIC_LIMIT;
  }
  return Math.max(1, Math.floor(value));
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isId(value) {
  return (
    value === null ||
    (typeof value === 'string' && value.length > 0) ||
    (typeof value === 'number' && Number.isFinite(value))
  );
}

function isRpcError(value) {
  return isRecord(value) && Number.isInteger(value['code']) && typeof value['message'] === 'string';
}

function idKey(value) {
  return `${typeof value}:${String(value)}`;
}

function classify(raw) {
  let message;
  try {
    message = JSON.parse(raw);
  } catch {
    return {
      kind: '无效',
      id: null,
      method: null,
      errorCode: -32700,
      reason: INVALID_REASON.parse,
    };
  }
  if (!isRecord(message) || message['jsonrpc'] !== '2.0') {
    return {
      kind: '无效',
      id: null,
      method: null,
      errorCode: -32600,
      reason: `${INVALID_REASON.structure}：缺少或错误的 jsonrpc`,
    };
  }

  const hasMethod = typeof message['method'] === 'string' && message['method'].length > 0;
  const hasResult = Object.prototype.hasOwnProperty.call(message, 'result');
  const hasError = Object.prototype.hasOwnProperty.call(message, 'error');
  const id = Object.prototype.hasOwnProperty.call(message, 'id') ? message['id'] : undefined;

  if (hasMethod) {
    if (hasResult || hasError) {
      return {
        kind: '无效',
        id: isId(id) ? id : null,
        method: message['method'],
        errorCode: -32600,
        reason: `${INVALID_REASON.structure}：请求或通知不能带 result/error`,
      };
    }
    if (id === undefined) {
      return { kind: '通知', id: null, method: message['method'] };
    }
    if (!isId(id)) {
      return {
        kind: '无效',
        id: null,
        method: message['method'],
        errorCode: -32600,
        reason: `${INVALID_REASON.structure}：id 类型不合法`,
      };
    }
    return { kind: '请求', id, method: message['method'] };
  }

  if (!hasResult && !hasError) {
    return {
      kind: '无效',
      id: isId(id) ? id : null,
      method: null,
      errorCode: -32600,
      reason: `${INVALID_REASON.structure}：既没有 method，也没有 result/error`,
    };
  }
  if (hasResult && hasError) {
    return {
      kind: '无效',
      id: isId(id) ? id : null,
      method: null,
      errorCode: -32600,
      reason: `${INVALID_REASON.structure}：result 与 error 不能同时出现`,
    };
  }
  if (!isId(id) || id === undefined) {
    return {
      kind: '无效',
      id: null,
      method: null,
      errorCode: -32600,
      reason: `${INVALID_REASON.structure}：响应缺少合法 id`,
    };
  }
  if (hasError && !isRpcError(message['error'])) {
    return {
      kind: '无效',
      id,
      method: null,
      errorCode: -32600,
      reason: `${INVALID_REASON.structure}：error 对象不合法`,
    };
  }
  return { kind: hasError ? '错误响应' : '响应', id, method: null };
}

function copyFrame(frame) {
  return { ...frame };
}

/**
 * 创建每会话一个环形缓冲的流量记录器。
 * options.limit 默认 500；options.onFrame 收到的是打过码的帧副本，抛错会被吞掉。
 */
export function createTrafficRecorder(options = {}) {
  const limit = normalizeLimit(options['limit']);
  const onFrame = typeof options['onFrame'] === 'function' ? options['onFrame'] : null;
  const now =
    typeof options['now'] === 'function' ? options['now'] : () => new Date().toISOString();
  const buffers = new Map();

  function emit(frame) {
    if (onFrame === null) {
      return;
    }
    try {
      onFrame(copyFrame(frame));
    } catch {
      // 事件消费方出错不影响 ACP 收发。
    }
  }

  function pair(buffer, requestSeq, responseSeq) {
    const request = buffer.frames.find((frame) => frame.seq === requestSeq);
    const response = buffer.frames.find((frame) => frame.seq === responseSeq);
    if (request === undefined || response === undefined) {
      return false;
    }
    request.pairedWith = responseSeq;
    response.pairedWith = requestSeq;
    emit(request);
    emit(response);
    return true;
  }

  function record(sessionId, direction, raw, meta = {}) {
    if (typeof sessionId !== 'string' || sessionId.length === 0 || typeof raw !== 'string') {
      return null;
    }
    let buffer = buffers.get(sessionId);
    if (buffer === undefined) {
      buffer = {
        frames: [],
        nextSeq: 1,
        pendingRequests: new Map(),
        pendingResponses: new Map(),
      };
      buffers.set(sessionId, buffer);
    }

    const parsed = classify(raw);
    const memberId =
      typeof meta['memberId'] === 'string' && meta['memberId'].length > 0
        ? meta['memberId']
        : 'unknown';
    const frame = {
      seq: buffer.nextSeq,
      sessionId,
      memberId,
      direction: direction === '收到' ? '收到' : '发出',
      time: now(),
      kind: parsed.kind,
      id: parsed.id,
      method: parsed.method,
      bytes: new TextEncoder().encode(raw).length,
      raw: redact(raw),
      pairedWith: null,
      ...(parsed.errorCode === undefined ? {} : { errorCode: parsed.errorCode }),
      ...(parsed.reason === undefined ? {} : { reason: parsed.reason }),
    };
    buffer.nextSeq += 1;
    buffer.frames.push(frame);
    while (buffer.frames.length > limit) {
      buffer.frames.shift();
    }

    let paired = false;
    if (frame.kind === '请求') {
      const responseSeq = buffer.pendingResponses.get(idKey(frame.id));
      if (responseSeq !== undefined) {
        buffer.pendingResponses.delete(idKey(frame.id));
        paired = pair(buffer, frame.seq, responseSeq);
      }
      if (!paired) {
        buffer.pendingRequests.set(idKey(frame.id), frame.seq);
      }
    } else if (frame.kind === '响应' || frame.kind === '错误响应') {
      const requestSeq = buffer.pendingRequests.get(idKey(frame.id));
      if (requestSeq !== undefined) {
        buffer.pendingRequests.delete(idKey(frame.id));
        paired = pair(buffer, requestSeq, frame.seq);
      }
      if (!paired) {
        buffer.pendingResponses.set(idKey(frame.id), frame.seq);
      }
    }

    if (!paired) {
      emit(frame);
    }
    return copyFrame(frame);
  }

  function listTraffic(sessionId, optionsForRead = {}) {
    if (typeof sessionId !== 'string' || sessionId.length === 0) {
      return [];
    }
    const buffer = buffers.get(sessionId);
    if (buffer === undefined) {
      return [];
    }
    const rawKind = optionsForRead['kind'];
    const kinds =
      typeof rawKind === 'string'
        ? [rawKind]
        : Array.isArray(rawKind) && rawKind.every((item) => typeof item === 'string')
          ? rawKind
          : null;
    const filtered =
      kinds === null ? buffer.frames : buffer.frames.filter((frame) => kinds.includes(frame.kind));
    const rawLimit = optionsForRead['limit'];
    const selected =
      typeof rawLimit === 'number' && Number.isFinite(rawLimit) && rawLimit >= 0
        ? filtered.slice(-Math.floor(rawLimit))
        : filtered;
    return selected.map(copyFrame);
  }

  function clearTraffic(sessionId) {
    if (typeof sessionId === 'string' && sessionId.length > 0) {
      buffers.delete(sessionId);
      return;
    }
    buffers.clear();
  }

  function dispose() {
    buffers.clear();
  }

  function size() {
    return buffers.size;
  }

  return { record, listTraffic, clearTraffic, dispose, size };
}
