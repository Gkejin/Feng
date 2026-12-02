/**
 * 「画布」插件后端命令路由：收 canvas/command，经 canvas/state 回执。
 * 文件动作全走 ctx.fs(scope)，不直接碰 node:fs；画布根目录取基座下发的数据文件夹下的「我的/画布」。
 */
import { join } from 'node:path';
import { createCanvas, listCanvases, loadCanvas, saveCanvas } from './store.mjs';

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

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function timestamp(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? 0 : parsed;
  }
  return 0;
}

export default function apply(ctx, resources) {
  let disposed = false;
  // 和资料库插件一致：根来自 resources.dataDir（基座下发的数据文件夹），默认作用域可写。
  const dataDir = isRecord(resources) && typeof resources['dataDir'] === 'string' && resources['dataDir'] !== ''
    ? resources['dataDir']
    : '';
  // 画布落在数据文件夹的「我的/画布」；目录不存在时由 store 的 mkdir(recursive) 按需建出来。
  const root = dataDir === '' ? '' : join(dataDir, '我的', '画布');
  const scopedFs = typeof ctx?.fs === 'function' ? ctx.fs() : null;

  /** 同一画布的 save 排队：上一笔写完成才发下一笔，避免自动保存交错写坏文件。 */
  const saveQueues = new Map();
  function enqueueSave(name, canvas) {
    const previous = saveQueues.get(name) ?? Promise.resolve();
    const task = previous.then(() => runSave(name, canvas));
    saveQueues.set(name, task);
    return task.finally(() => {
      if (saveQueues.get(name) === task) saveQueues.delete(name);
    });
  }

  async function runSave(name, canvas) {
    const existing = await loadCanvas(scopedFs, root, name);
    const merged = {
      nodes: canvas.nodes,
      edges: canvas.edges,
    };
    // 保留原文件的 createdAt；load 不到就当新建（store 会填当前时间）。
    if (existing.ok) merged.createdAt = existing.canvas.createdAt;
    return saveCanvas(scopedFs, root, name, merged);
  }

  async function execute(op, record) {
    if (root === '' || scopedFs === null) {
      return { ok: false, error: '画布文件能力不可用' };
    }
    switch (op) {
      case 'canvas.list': {
        const canvases = await listCanvases(scopedFs, root);
        return {
          ok: true,
          canvases: canvases.map((item) => ({ name: item.name, updatedAt: timestamp(item.updatedAt) })),
        };
      }
      case 'canvas.create': {
        if (typeof record['name'] !== 'string') return { ok: false, error: '参数不对' };
        return createCanvas(scopedFs, root, record['name']);
      }
      case 'canvas.load': {
        if (typeof record['name'] !== 'string') return { ok: false, error: '参数不对' };
        const loaded = await loadCanvas(scopedFs, root, record['name']);
        if (!loaded.ok) return loaded;
        return { ok: true, canvas: { nodes: loaded.canvas.nodes, edges: loaded.canvas.edges } };
      }
      case 'canvas.save': {
        if (typeof record['name'] !== 'string' || !isRecord(record['canvas'])) {
          return { ok: false, error: '参数不对' };
        }
        return enqueueSave(record['name'], record['canvas']);
      }
      default:
        return { ok: false, error: 'unknown-op' };
    }
  }

  const onCommand = (payload) => {
    const record = isRecord(payload) ? payload : {};
    const op = typeof record['op'] === 'string' ? record['op'] : '';
    const requestId = typeof record['requestId'] === 'string' ? record['requestId'] : '';
    Promise.resolve()
      .then(() => execute(op, record))
      .then((result) => {
        if (disposed) return;
        emitState(ctx, { requestId, op, ...result });
      })
      .catch((error) => {
        if (disposed) return;
        emitState(ctx, {
          requestId,
          op,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
      });
  };

  ctx.effect(() => {
    const stopCommand = ctx.on(COMMAND_EVENT, onCommand);
    return () => {
      if (typeof stopCommand === 'function') stopCommand();
    };
  }, 'canvas:events');

  // 保留空服务占位，供外壳识别插件提供的能力（本轮命令走事件，不依赖 service 调用）。
  const service = {};
  const stopProvide =
    isRecord(resources) && typeof resources['provide'] === 'function'
      ? resources['provide']('service', service)
      : null;

  return () => {
    disposed = true;
    if (isRecord(stopProvide) && typeof stopProvide.dispose === 'function') {
      stopProvide.dispose();
    }
  };
}
