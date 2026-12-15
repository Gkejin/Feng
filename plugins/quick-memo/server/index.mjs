/**
 * 「随手记」插件后端：收 quick-memo/command，经 quick-memo/state 回执（带 requestId）。
 * 速记小窗（外壳）和整页（界面）都走这一条命令通道；图片由外壳直接落盘到「随手记/附件/」，
 * 这里只记相对路径、按需读回缩略图。
 * 可选联动：项目工作台的 projects:registry 给项目标签下拉，任务中心的 task-board:center 收草稿；
 * 两样没装或关着都照常能用，只是少了那份清单或那个按钮。
 */
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { extname, join } from 'node:path';
import {
  QUICK_MEMO_COMMAND_EVENT,
  QUICK_MEMO_OPS,
  QUICK_MEMO_STATE_EVENT,
  quickMemoThumbnailName,
} from '@feng/contracts';
import { MEMO_DIR, attachmentPathOf, createMemoStore, projectOf } from './store.mjs';
import { buildSummary, buildTaskDraft, TASK_TITLE_MAX } from './summary.mjs';

const COMMAND_EVENT = QUICK_MEMO_COMMAND_EVENT;
const STATE_EVENT = QUICK_MEMO_STATE_EVENT;
const PLUGIN_LOG_EVENT = 'plugin/log';
const PLUGIN_ID = 'quick-memo';
const PROJECTS_SERVICE = 'projects:registry';
const TASK_CENTER_SERVICE = 'task-board:center';
/** 缩略图读回的上限：外壳收图时已经限过 20 MB，这里再兜一道。 */
const MAX_ASSET_BYTES = 20 * 1024 * 1024;
const ASSET_MIME = Object.freeze({
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
});
/** 缩略图文件名：外壳存图时另存一张「原名-thumb.png」，起名规矩只在 contracts 的 quickMemoThumbnailName。 */
export function thumbnailPathOf(absolute) {
  return quickMemoThumbnailName(absolute);
}

/** 新增条目按请求号去重时记住最近多少个：只为接住速记小框超时后同一份草稿的重发。 */
const RECENT_ADD_LIMIT = 100;
/** 项目清单最多取多少个名字进下拉。 */
const MAX_REGISTRY_PROJECTS = 200;

const GENERIC_ERROR = '随手记没能完成这一步，再试一次；一直这样就重启风';
const ENGLISH_ERROR_MARK = /(Error:|ENOENT|EACCES|EPERM|EEXIST|EISDIR|ENOTDIR|ERR_[A-Z0-9_]+)/iu;

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 插件不写 console：留痕经 plugin/log 交基座写日志。 */
function log(ctx, level, message) {
  ctx.emit(PLUGIN_LOG_EVENT, { type: PLUGIN_LOG_EVENT, pluginId: PLUGIN_ID, level, message });
}

function emitState(ctx, fields) {
  ctx.emit(STATE_EVENT, { type: STATE_EVENT, pluginId: PLUGIN_ID, state: fields });
}

/** 出错文案：中文人话原样带回；英文异常、错误码换成日常提示。 */
export function errorTextOf(error) {
  const message = error instanceof Error ? error.message : String(error);
  if (message !== '' && /[一-鿿]/u.test(message) && !ENGLISH_ERROR_MARK.test(message)) {
    return message;
  }
  return GENERIC_ERROR;
}

/** 可选服务：直接取属性会抛就走 reflect，取不到返回 null。每次用时现取，晚装上的也认得。 */
export function optionalService(ctx, name) {
  try {
    const direct = ctx?.[name];
    if (direct !== undefined && direct !== null) return direct;
  } catch {
    // 没注入时直接取会抛，继续走 reflect。
  }
  try {
    const value =
      typeof ctx?.reflect?.get === 'function' ? ctx.reflect.get(name, false) : undefined;
    return value === undefined || value === null ? null : value;
  } catch {
    return null;
  }
}

/**
 * 项目工作台登记的项目名：只取名字，不碰路径；服务没有、抛错、返回不像清单都当空清单。
 */
export async function registryProjectNames(service) {
  if (service === null || typeof service?.list !== 'function')
    return { available: false, names: [] };
  try {
    const listed = await service.list();
    const records = Array.isArray(listed)
      ? listed
      : isRecord(listed) && Array.isArray(listed['projects'])
        ? listed['projects']
        : [];
    const names = [];
    for (const record of records) {
      const name = isRecord(record) ? projectOf(record['name']) : projectOf(record);
      if (name !== '' && !names.includes(name)) names.push(name);
      if (names.length >= MAX_REGISTRY_PROJECTS) break;
    }
    return { available: true, names };
  } catch {
    return { available: false, names: [] };
  }
}

function taskCenterOf(ctx) {
  const service = optionalService(ctx, TASK_CENTER_SERVICE);
  return service !== null && typeof service.publish === 'function' ? service : null;
}

/**
 * 发布的请求号：同几条、同标题、同补充说明算出同一个号。任务中心按请求号去重，
 * 发出去了却没收到回话（写盘失败、界面等超时）再点一次，只会是同一件；改了内容才是新的一件。
 */
export function publishRequestId(ids, title, goal) {
  const digest = createHash('sha256')
    .update(JSON.stringify({ ids: [...ids].sort(), title, goal }))
    .digest('hex')
    .slice(0, 32);
  return `quick-memo-publish-${digest}`;
}

/** 草稿发进任务中心：按用户身份发，标题、补充说明都是脱敏后的。 */
function publishDraft(center, title, goal, requestId) {
  const result = center.publish({ role: 'user' }, { title, goal }, requestId);
  if (isRecord(result) && result['ok'] === true) {
    const task = isRecord(result['task']) ? result['task'] : {};
    return { ok: true, taskId: typeof task['id'] === 'string' ? task['id'] : '' };
  }
  const error = isRecord(result) && typeof result['error'] === 'string' ? result['error'] : '';
  return { ok: false, error: error === '' ? '任务中心没收下这份草稿' : `任务中心没收下：${error}` };
}

export default function apply(ctx, resources) {
  let disposed = false;
  const dataDir =
    isRecord(resources) && typeof resources['dataDir'] === 'string' && resources['dataDir'] !== ''
      ? resources['dataDir']
      : '';
  const scopedFs = typeof ctx?.fs === 'function' ? ctx.fs() : null;
  const store =
    dataDir === '' || scopedFs === null
      ? null
      : createMemoStore({
          fs: scopedFs,
          root: dataDir,
          now:
            isRecord(resources) && typeof resources['now'] === 'function'
              ? resources['now']
              : Date.now,
          log: (level, message) => log(ctx, level, message),
        });
  const attachmentRoot = dataDir === '' ? '' : join(dataDir, MEMO_DIR);
  /** 最近新增的请求号和结果：速记小框等回话超时、同一份草稿再按 Enter 用的是同一个号，只存一条。 */
  const recentAdds = new Map();

  function addOnce(record) {
    const requestId = typeof record['requestId'] === 'string' ? record['requestId'] : '';
    if (requestId === '') return store.add(record);
    const earlier = recentAdds.get(requestId);
    if (earlier !== undefined) return earlier;
    const result = store.add(record).then((reply) => {
      // 没存成的不记：下次同一个号可以再试。
      if (reply?.ok !== true) recentAdds.delete(requestId);
      return reply;
    });
    recentAdds.set(requestId, result);
    if (recentAdds.size > RECENT_ADD_LIMIT) {
      recentAdds.delete(recentAdds.keys().next().value);
    }
    return result;
  }

  /** 附件相对路径换成本插件数据文件夹里的绝对路径；不合规返回 null。 */
  function attachmentAbsolute(value) {
    const path = attachmentPathOf(value);
    return path === null ? null : join(attachmentRoot, ...path.split('/'));
  }

  async function removeAttachments(removedEntries) {
    for (const entry of removedEntries) {
      for (const path of entry.attachments) {
        if (await store.attachmentInUse(path)) continue;
        const absolute = attachmentAbsolute(path);
        if (absolute === null) continue;
        // 原图和外壳另存的缩略图一起走；老条目没有缩略图，不存在就跳过。
        for (const target of [absolute, thumbnailPathOf(absolute)]) {
          try {
            if (target !== absolute && !(await scopedFs.exists(target))) continue;
            if (typeof scopedFs.trash === 'function') await scopedFs.trash(target);
            else await scopedFs.remove(target);
          } catch (error) {
            log(ctx, 'warn', `随手记附件没删掉：${errorTextOf(error)}`);
          }
        }
      }
    }
  }

  async function execute(op, record) {
    if (store === null) return { ok: false, error: '随手记的文件能力不可用，重启风再试' };
    switch (op) {
      case QUICK_MEMO_OPS.list:
        return store.list(record);
      case QUICK_MEMO_OPS.add:
        return addOnce(record);
      case QUICK_MEMO_OPS.update:
        return store.update(record);
      case QUICK_MEMO_OPS.setStatus:
        return store.setStatus(record);
      case QUICK_MEMO_OPS.purge: {
        const purged = await store.purge(record);
        if (purged.ok !== true) return purged;
        await removeAttachments(purged.removed);
        return { ok: true, ids: purged.removed.map((entry) => entry.id) };
      }
      case QUICK_MEMO_OPS.asset: {
        const absolute = attachmentAbsolute(record['path']);
        if (absolute === null) return { ok: false, error: '图片位置不对' };
        const mime = ASSET_MIME[extname(absolute).slice(1).toLowerCase()];
        if (mime === undefined) return { ok: false, error: '不支持的图片格式' };
        if (typeof scopedFs.readBytes !== 'function') {
          return { ok: false, error: '这个版本的风读不了图片，更新风后再看' };
        }
        // 整页列表只要缩略图：有外壳另存的小图就读它，不把原图（最大 20 MB）整张读进界面；老条目才读原图。
        const thumb = thumbnailPathOf(absolute);
        const useThumb = await scopedFs.exists(thumb).catch(() => false);
        const bytes = await scopedFs.readBytes(useThumb ? thumb : absolute, {
          maxBytes: MAX_ASSET_BYTES,
        });
        return {
          ok: true,
          path: attachmentPathOf(record['path']),
          thumbnail: useThumb,
          dataUrl: `data:${useThumb ? 'image/png' : mime};base64,${Buffer.from(bytes).toString('base64')}`,
        };
      }
      case QUICK_MEMO_OPS.projects: {
        const registry = await registryProjectNames(optionalService(ctx, PROJECTS_SERVICE));
        const history = await store.history();
        return {
          ok: true,
          registryAvailable: registry.available,
          registry: registry.names,
          history: history.filter((name) => !registry.names.includes(name)),
          taskCenterAvailable: taskCenterOf(ctx) !== null,
        };
      }
      case QUICK_MEMO_OPS.summary: {
        const picked = await store.pick(record['ids']);
        if (picked.length === 0) return { ok: false, error: '先勾选要汇总的条目' };
        const summary = buildSummary(picked);
        return { ok: true, text: summary.text, count: summary.count, removed: summary.removed };
      }
      case QUICK_MEMO_OPS.taskDraft: {
        const picked = await store.pick(record['ids']);
        if (picked.length === 0) return { ok: false, error: '先勾选要转成任务的条目' };
        const draft = buildTaskDraft(picked);
        const center = taskCenterOf(ctx);
        if (record['publish'] !== true) {
          return { ok: true, ...draft, taskCenterAvailable: center !== null };
        }
        if (center === null) {
          return { ok: false, error: '任务中心没开，草稿已经备好，可以先复制' };
        }
        // 界面上改过的标题、补充说明照用，但仍要过长度；没给就用刚生成的。
        const title =
          typeof record['title'] === 'string' && record['title'].trim() !== ''
            ? record['title'].trim()
            : draft.title;
        if ([...title].length > TASK_TITLE_MAX) {
          return { ok: false, error: `标题最多 ${String(TASK_TITLE_MAX)} 个字，多的写进补充说明` };
        }
        const goal =
          typeof record['goal'] === 'string' && record['goal'].trim() !== ''
            ? record['goal'].trim()
            : draft.goal;
        // 已派活的不再发：再发就是任务中心里两件一样的。真要重发，先归档再放回待处理。
        const sent = picked.filter((entry) => entry.status === 'dispatched').length;
        if (sent > 0) {
          return {
            ok: false,
            error: `选中的有 ${String(sent)} 条已经发过任务中心（在「已派活」里），没再发；真要重发，先归档再放回待处理`,
          };
        }
        const ids = picked.map((entry) => entry.id);
        const published = publishDraft(center, title, goal, publishRequestId(ids, title, goal));
        if (!published.ok) return published;
        // 任务已经发出：标「已派活」没成也回成功，说清还差哪一步，免得用户以为没发、再发一件。
        let marked;
        try {
          const result = await store.setStatus({ ids, status: 'dispatched' });
          marked = result?.ok !== false;
        } catch (error) {
          log(ctx, 'warn', `随手记发到任务中心后没标上已派活：${errorTextOf(error)}`);
          marked = false;
        }
        return {
          ok: true,
          published: true,
          taskId: published.taskId,
          count: picked.length,
          ...(marked
            ? {}
            : { warning: '任务已经发到任务中心，但这几条没标上「已派活」，到列表里手动归档就行' }),
        };
      }
      default:
        return { ok: false, error: '这个版本的随手记还不认得这个操作，更新风后再试' };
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
        log(
          ctx,
          'warn',
          `随手记命令 ${op} 出错：${error instanceof Error ? error.message : String(error)}`,
        );
        emitState(ctx, { requestId, op, ok: false, error: errorTextOf(error) });
      });
  };

  ctx.effect(() => {
    const stopCommand = ctx.on(COMMAND_EVENT, onCommand);
    return () => {
      if (typeof stopCommand === 'function') stopCommand();
    };
  }, 'quick-memo:events');

  /** 只读服务：本机主会话或资料库直接取「待处理」清单；条目是拷贝，改了也不影响存储。 */
  const service = Object.freeze({
    async listPending() {
      if (store === null || disposed) return [];
      const listed = await store.list({ status: 'pending' });
      return listed.entries;
    },
    async list(filter) {
      if (store === null || disposed) return [];
      const listed = await store.list(filter);
      return listed.entries;
    },
    async get(id) {
      if (store === null || disposed || typeof id !== 'string') return null;
      return store.get(id);
    },
    /** 待处理条目的脱敏清单，和整页「复制脱敏汇总」同一套规则。 */
    async pendingSummary() {
      if (store === null || disposed) return { text: '', count: 0 };
      const listed = await store.list({ status: 'pending' });
      const summary = buildSummary(listed.entries);
      return { text: summary.text, count: summary.count };
    },
  });
  const stopProvide =
    isRecord(resources) && typeof resources['provide'] === 'function'
      ? resources['provide']('service', service)
      : null;

  return () => {
    disposed = true;
    if (isRecord(stopProvide) && typeof stopProvide.dispose === 'function') stopProvide.dispose();
    else if (typeof stopProvide === 'function') stopProvide();
  };
}
