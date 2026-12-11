/**
 * 资料库插件命令：命令进、状态出。参数校验、错误文案照外壳旧 IPC，
 * 这里只做校验和转交，真正的搜索、扫描、组装都在 service 里。
 */
import { isAbsolute, resolve } from 'node:path';

export const KNOWLEDGE_PLUGIN_ID = 'knowledge';
export const KNOWLEDGE_COMMAND_EVENT = 'knowledge/command';
export const KNOWLEDGE_STATE_EVENT = 'knowledge/state';

/** 命令白名单，和外壳旧通道的几条一一对应。 */
const OPS = new Set(['graph', 'images', 'recommend', 'passages', 'ask', 'mcp']);

const MSG = {
  directory: '资料文件夹必须是这台电脑上的完整文件夹位置',
  mismatch: '资料文件夹和设置里选的文件夹不一致',
  recommend: '生成推荐需要提供资料文件夹和笔记在这台电脑上的完整位置',
  recommendLimit: '推荐数量必须是数字',
  passages: '段落检索命令必须给资料文件夹和问题',
  passagesLimit: '段落数量必须是数字',
  ask: '问答命令要给问题和资料文件夹',
  badOp: '知识命令格式不对',
};

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function samePath(left, right, platform) {
  const a = resolve(left);
  const b = resolve(right);
  return platform === 'win32' ? a.toLocaleLowerCase() === b.toLocaleLowerCase() : a === b;
}

function emitState(ctx, op, fields, requestId) {
  const state = {
    type: KNOWLEDGE_STATE_EVENT,
    pluginId: KNOWLEDGE_PLUGIN_ID,
    op,
    ...(typeof requestId === 'string' ? { requestId } : {}),
    ...fields,
  };
  ctx.emit(KNOWLEDGE_STATE_EVENT, state);
  return state;
}

/**
 * 处理一条资料库命令：先按旧 IPC 的口径校验，再转给 service。
 * 结果按旧 IPC 的形状放在 result 里；失败按命令事件的惯例发一条带错误文案的状态，
 * 不往外抛（宿主用 cordis emit 不会 await 监听器，抛出去只会变成无人接的拒绝）。
 */
export async function handleKnowledgeCommand(ctx, service, payload, dependencies = {}) {
  const record = isRecord(payload) ? payload : {};
  const op = record['op'];
  const platform = dependencies.platform ?? process.platform;
  const getSettings = dependencies.getSettings;

  async function checkDirectory(directory) {
    if (typeof getSettings !== 'function') return;
    const view = await getSettings();
    const values = isRecord(view) && isRecord(view.values) ? view.values : {};
    const allowed = values['knowledge.directory'];
    if (typeof allowed !== 'string' || !samePath(directory, allowed, platform)) {
      throw new Error(MSG.mismatch);
    }
  }

  try {
    if (!OPS.has(op)) throw new Error(MSG.badOp);

    let result;
    if (op === 'graph' || op === 'images') {
      const directory = record['directory'];
      if (typeof directory !== 'string' || !isAbsolute(directory)) {
        throw new Error(MSG.directory);
      }
      await checkDirectory(directory);
      if (op === 'graph') {
        result = await service.graph(directory);
      } else {
        result = await service.images(
          directory,
          typeof record['query'] === 'string' ? record['query'] : '',
          typeof record['color'] === 'string' ? record['color'] : '',
          typeof record['style'] === 'string' ? record['style'] : '',
          {
            analyze: dependencies.analyze,
            ...(dependencies.imageIndex === undefined ? {} : { index: dependencies.imageIndex }),
          },
        );
      }
    } else if (op === 'recommend') {
      const directory = record['directory'];
      const path = record['path'];
      const limit = record['limit'];
      if (
        typeof directory !== 'string' ||
        !isAbsolute(directory) ||
        typeof path !== 'string' ||
        !isAbsolute(path)
      ) {
        throw new Error(MSG.recommend);
      }
      if (limit !== undefined && typeof limit !== 'number') {
        throw new Error(MSG.recommendLimit);
      }
      await checkDirectory(directory);
      result = await service.recommend(path, {
        directory,
        ...(limit === undefined ? {} : { limit }),
      });
    } else if (op === 'passages') {
      const directory = record['directory'];
      const question = record['question'];
      const limit = record['limit'];
      const statusOnly = record['statusOnly'];
      if (typeof directory !== 'string' || !isAbsolute(directory) || typeof question !== 'string') {
        throw new Error(MSG.passages);
      }
      if (statusOnly !== undefined && typeof statusOnly !== 'boolean') {
        throw new Error(MSG.passages);
      }
      if (limit !== undefined && typeof limit !== 'number') {
        throw new Error(MSG.passagesLimit);
      }
      await checkDirectory(directory);
      const wanted = Number.isFinite(limit) ? Math.trunc(limit) : 5;
      result = await service.passages(
        directory,
        question,
        Math.min(Math.max(wanted, 1), 20),
        ...(statusOnly === true ? [{ statusOnly: true }] : []),
      );
    } else if (op === 'ask') {
      const question = record['question'];
      if (typeof question !== 'string' || question === '') throw new Error(MSG.ask);
      const passages = Array.isArray(record['passages']) ? record['passages'] : [];
      result = await service.ask(question, passages);
    } else {
      // mcp：整条子命令转给服务，由它按搜索、读原文分发。
      const command = isRecord(record['command']) ? record['command'] : {};
      result = await service.mcp(command);
    }

    return emitState(ctx, op, { ok: true, result }, record['requestId']);
  } catch (error) {
    return emitState(
      ctx,
      op,
      {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      },
      record['requestId'],
    );
  }
}
