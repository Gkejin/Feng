/**
 * 「模型服务」插件命令：命令进、状态出。参数校验、错误文案照外壳旧通道，
 * 这里只做校验和转交，真正的增删改、测连通、选用都在 service 里。
 * setKey（新输入密钥）不进插件命令，明文只在外壳专用通道经手。
 */
import { FENG_LAUNCH_OP } from './feng-launch.mjs';

export const MODEL_SERVICES_PLUGIN_ID = 'model-services';
export const MODEL_SERVICES_COMMAND_EVENT = 'model-services/command';
export const MODEL_SERVICES_STATE_EVENT = 'model-services/state';

/** 命令白名单，和外壳旧通道的七条一一对应。 */
const OPS = new Set([
  'list',
  'save',
  'remove',
  'setKey',
  'clearKey',
  'test',
  'choose',
  FENG_LAUNCH_OP,
]);

const MSG = {
  badOp: '模型服务命令格式不对',
  setKey: '新密钥只在外壳保存，不经插件命令',
};

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function emitState(ctx, op, fields, requestId) {
  const state = {
    type: MODEL_SERVICES_STATE_EVENT,
    pluginId: MODEL_SERVICES_PLUGIN_ID,
    op,
    // 外壳给的 requestId 原样回显：基座的命令回包里没有这条状态，外壳按它对上回执。
    ...(requestId === '' ? {} : { requestId }),
    ...fields,
  };
  ctx.emit(MODEL_SERVICES_STATE_EVENT, state);
  return state;
}

/**
 * 处理一条模型服务命令：先按旧 IPC 的口径认 op，再转给 service。
 * 结果按事件回执的惯例放在 result 里；失败发一条带错误文案的状态，不往外抛
 * （宿主用 cordis emit 不会 await 监听器，抛出去只会变成无人接的拒绝）。
 * setKey 即使误送进来也只回错误，绝不转给服务、绝不碰明文。
 */
export async function handleModelServicesCommand(ctx, service, payload) {
  const record = isRecord(payload) ? payload : {};
  const op = record['op'];
  const requestId = typeof record['requestId'] === 'string' ? record['requestId'] : '';

  try {
    if (!OPS.has(op)) throw new Error(MSG.badOp);
    if (op === 'setKey') throw new Error(MSG.setKey);

    let result;
    if (op === 'list') {
      result = await service.list();
    } else if (op === 'save') {
      const draft = record['service'];
      // 免密标记跟服务资料一起交给后端；明文密钥仍不进插件命令。
      result = await service.save(
        isRecord(draft) && record['noKey'] === true ? { ...draft, noKey: true } : draft,
      );
    } else if (op === 'remove') {
      result = await service.remove(record['id']);
    } else if (op === 'clearKey') {
      result = await service.clearKey(record['id']);
    } else if (op === 'test') {
      result = await service.test(record['id']);
    } else if (op === FENG_LAUNCH_OP) {
      // 重连时外壳叫插件重算风模型启动配置；明文留在外壳，这里只给服务编号和模型。
      result = await service.fengLaunch();
    } else {
      // choose：选用目标与模型串
      result = await service.choose(record['target'], record['choice']);
    }

    return emitState(ctx, op, { ok: true, result }, requestId);
  } catch (error) {
    return emitState(
      ctx,
      op,
      {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      },
      requestId,
    );
  }
}
