/**
 * 「画布」插件后端：第 0 轮只搭空命令路由。
 * 收 canvas/command，按 requestId 把回执发回 canvas/state；
 * 具体 op（编辑、导入、导出）后面几轮再往 command 里加，这里先把路打通。
 */
const COMMAND_EVENT = 'canvas/command';
const STATE_EVENT = 'canvas/state';
const PLUGIN_ID = 'canvas';

/** 命令回执放进状态事件，外壳按 requestId 认是哪一条。 */
function emitState(ctx, fields) {
  ctx.emit(STATE_EVENT, {
    type: STATE_EVENT,
    pluginId: PLUGIN_ID,
    state: fields,
  });
}

/** 空路由：还没有任何 op，一律回「不认识的命令」，免得调用方当成做成了。 */
function command(ctx, payload) {
  const record = isRecord(payload) ? payload : {};
  const op = typeof record['op'] === 'string' ? record['op'] : '';
  const requestId = typeof record['requestId'] === 'string' ? record['requestId'] : '';
  emitState(ctx, { requestId, op, ok: false, error: 'unknown-op' });
}

export default function apply(ctx, resources) {
  ctx.effect(() => {
    const stopCommand = ctx.on(COMMAND_EVENT, (payload) => command(ctx, payload));
    return () => {
      if (typeof stopCommand === 'function') stopCommand();
    };
  }, 'canvas:events');

  // 骨架阶段先提供一个空服务，等后面几轮再往里填画布能力。
  const service = {};
  const stopProvide =
    isRecord(resources) && typeof resources['provide'] === 'function'
      ? resources['provide']('service', service)
      : null;

  return () => {
    if (isRecord(stopProvide) && typeof stopProvide.dispose === 'function') {
      stopProvide.dispose();
    }
  };
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
