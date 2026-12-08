/**
 * 「画布」插件后端命令路由：收 canvas/command，经 canvas/state 回执。
 * 文件动作全走 ctx.fs(scope)，不直接碰 node:fs；画布根目录取基座下发的数据文件夹下的「画布」。
 */
import { Buffer } from 'node:buffer';
import { extname, join } from 'node:path';
import { askHost } from '@feng/contracts';
import {
  canvasNameValid,
  canvasPaths,
  createCanvas,
  gcAssets,
  ASSET_GC_OLDER_THAN_MS,
  listCanvases,
  loadCanvas,
  saveCanvas,
  toAssetAbsolute,
} from './store.mjs';

const COMMAND_EVENT = 'canvas/command';
const STATE_EVENT = 'canvas/state';
const PLUGIN_LOG_EVENT = 'plugin/log';
const PLUGIN_ID = 'canvas';
/** 单张素材最大 30 MB；再大不读进内存。 */
const MAX_ASSET_BYTES = 30 * 1024 * 1024;
/** 只认这几种图片扩展名。 */
const ASSET_MIME = Object.freeze({
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
});

/** 插件不写 console：留痕经 plugin/log 交基座写日志。 */
function log(ctx, level, message) {
  ctx.emit(PLUGIN_LOG_EVENT, { type: PLUGIN_LOG_EVENT, pluginId: PLUGIN_ID, level, message });
}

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

/** 出错回执的文案：外壳给的中文人话原样保留；英文异常、错误码、空串换成日常中文提示。 */
const CANVAS_ERROR_TEXT =
  '没能完成画布操作，可能是文件夹位置变了或没有权限；到设置里重新选画布文件夹再试';
const ENGLISH_ERROR_MARK = /(Error:|ENOENT|EACCES|EPERM|EEXIST|EISDIR|ENOTDIR|ERR_[A-Z0-9_]+)/i;
function canvasErrorText(error) {
  const message = error instanceof Error ? error.message : String(error);
  if (message !== '' && /[\u4e00-\u9fff]/.test(message) && !ENGLISH_ERROR_MARK.test(message)) {
    return message;
  }
  return CANVAS_ERROR_TEXT;
}

/** 请外壳代办：单测经 resources.askHost 注入假代办，真实运行用契约里的 askHost 走 host/request。 */
function hostAskerOf(ctx, resources) {
  return isRecord(resources) && typeof resources['askHost'] === 'function'
    ? resources['askHost']
    : (op, args) => askHost(ctx, op, args);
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
  const dataDir =
    isRecord(resources) && typeof resources['dataDir'] === 'string' && resources['dataDir'] !== ''
      ? resources['dataDir']
      : '';
  // 画布落在风数据文件夹里本插件的那层「插件数据/canvas/画布」；不放「我的」，那是记忆仓库，图片会撑大它的 git。
  const root = dataDir === '' ? '' : join(dataDir, '画布');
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
    // 带了读时的版本（baseUpdatedAt）：和磁盘上当前的 updatedAt 不一样，说明别处刚存过，别整份盖掉，回冲突并附磁盘最新内容。
    if (
      canvas.baseUpdatedAt !== undefined &&
      existing.ok &&
      timestamp(canvas.baseUpdatedAt) !== timestamp(existing.canvas.updatedAt)
    ) {
      return {
        ok: false,
        conflict: true,
        canvas: { nodes: existing.canvas.nodes, edges: existing.canvas.edges },
      };
    }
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
        const listed = await listCanvases(scopedFs, root);
        if (isRecord(listed) && listed.ok === false) return listed;
        return {
          ok: true,
          canvases: listed.map((item) => ({
            name: item.name,
            updatedAt: timestamp(item.updatedAt),
          })),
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
        const paths = canvasPaths(root, record['name']);
        const keep = new Set();
        for (const node of loaded.canvas.nodes) {
          if (!isRecord(node) || !isRecord(node['data'])) continue;
          const src = node['data']['src'];
          if (typeof src !== 'string') continue;
          const rel = src.replaceAll('\\', '/');
          // 只把真正在「素材/」里的路径算作引用，带 .. 或绝对路径的无效路径不挡清理。
          if (toAssetAbsolute(paths.dir, rel) !== null) keep.add(rel);
        }
        // 只在打开画布时收，不挡回执；保存时不删，撤销删除还有机会保住原件。
        void gcAssets(scopedFs, paths, keep, {
          olderThanMs: ASSET_GC_OLDER_THAN_MS,
          log: (level, message) => log(ctx, level, message),
        }).then(
          (trashed) => {
            if (trashed.length > 0) {
              log(ctx, 'info', `画布素材清理：送回收站 ${trashed.join('、')}`);
            }
          },
          (error) => {
            log(ctx, 'warn', `画布素材清理没跑完：${canvasErrorText(error)}`);
          },
        );
        return { ok: true, canvas: { nodes: loaded.canvas.nodes, edges: loaded.canvas.edges } };
      }
      case 'canvas.save': {
        if (typeof record['name'] !== 'string' || !isRecord(record['canvas'])) {
          return { ok: false, error: '参数不对' };
        }
        // baseUpdatedAt 是客户端读到这张画布时的 updatedAt，随 canvas 传进排队，runSave 里做版本比对。
        const canvas = { ...record['canvas'] };
        if (record['baseUpdatedAt'] !== undefined) canvas.baseUpdatedAt = record['baseUpdatedAt'];
        return enqueueSave(record['name'], canvas);
      }
      case 'canvas.import': {
        if (typeof record['name'] !== 'string' || !canvasNameValid(record['name'])) {
          return { ok: false, error: '画布名无效' };
        }
        try {
          const reply = await hostAskerOf(ctx, resources)('canvasImport', {
            canvas: record['name'],
          });
          if (isRecord(reply) && reply['canceled'] === true) {
            return { ok: true, canceled: true };
          }
          if (
            !isRecord(reply) ||
            !Array.isArray(reply['files']) ||
            !Array.isArray(reply['skipped'])
          ) {
            return { ok: false, error: '导入结果无效' };
          }
          return { ok: true, files: reply['files'], skipped: reply['skipped'] };
        } catch (error) {
          return { ok: false, error: canvasErrorText(error) };
        }
      }
      case 'canvas.export': {
        const files = record['files'];
        if (
          !Array.isArray(files) ||
          files.some(
            (item) =>
              !isRecord(item) ||
              typeof item['fileName'] !== 'string' ||
              typeof item['base64'] !== 'string',
          )
        ) {
          return { ok: false, error: '参数不对' };
        }
        try {
          const reply = await hostAskerOf(ctx, resources)('canvasExportFolder', { files });
          if (isRecord(reply) && reply['canceled'] === true) {
            return { ok: true, canceled: true };
          }
          if (
            !isRecord(reply) ||
            typeof reply['folder'] !== 'string' ||
            !Array.isArray(reply['written']) ||
            !Array.isArray(reply['failed'])
          ) {
            return { ok: false, error: '导出结果无效' };
          }
          return {
            ok: true,
            folder: reply['folder'],
            written: reply['written'],
            failed: reply['failed'],
          };
        } catch (error) {
          return { ok: false, error: canvasErrorText(error) };
        }
      }
      case 'canvas.asset': {
        const name = record['name'];
        const relPath = record['path'];
        if (typeof name !== 'string' || typeof relPath !== 'string') {
          return { ok: false, error: '参数不对' };
        }
        if (!canvasNameValid(name)) return { ok: false, error: '画布名无效' };
        const abs = toAssetAbsolute(canvasPaths(root, name).dir, relPath);
        if (abs === null) return { ok: false, error: '素材路径无效' };
        const mime = ASSET_MIME[extname(abs).slice(1).toLowerCase()];
        if (mime === undefined) return { ok: false, error: '不支持的图片格式' };
        try {
          const size = await scopedFs.size(abs);
          if (size > MAX_ASSET_BYTES) return { ok: false, error: '图片超过 30 MB' };
          if (typeof scopedFs.readBytes !== 'function') {
            return { ok: false, error: '文件读取能力不支持读字节' };
          }
          const bytes = await scopedFs.readBytes(abs, { maxBytes: MAX_ASSET_BYTES });
          const base64 = Buffer.from(bytes).toString('base64');
          return { ok: true, dataUrl: `data:${mime};base64,${base64}` };
        } catch (error) {
          return { ok: false, error: canvasErrorText(error) };
        }
      }
      default:
        return {
          ok: false,
          error: '这个操作风暂时认不出来；关掉画布再打开，或点重试',
          message: '这个操作风暂时认不出来；关掉画布再打开，或点重试',
        };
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
          error: canvasErrorText(error),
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
