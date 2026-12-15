/**
 * 「我的资源」插件后端：收 my-resources/command，经 my-resources/state 回执（带 requestId）；
 * 清单有变时再发一条不带 requestId 的 changed，开着的整页跟着刷新。
 * 另外两件事：离续费或到期还剩 3 天以内时发系统通知（notify/test，经外壳按用户的通知设置弹出）；
 * 给 AI 一个只读的「查资源」MCP 工具，启动配置经 my-resources:service 的 mcpLaunch 交给派活插件挂上。
 * 关掉插件时：命令监听、定时器、服务一并收回，mcpLaunch 回 null，派活插件不再挂这个工具。
 */
import { join } from 'node:path';
import { REMIND_DAYS, dueReminders, queryResources, sortResources, todayKey } from './model.mjs';
import { createResourceStore } from './store.mjs';

export const COMMAND_EVENT = 'my-resources/command';
export const STATE_EVENT = 'my-resources/state';
const NOTIFY_EVENT = 'notify/test';
const PLUGIN_LOG_EVENT = 'plugin/log';
export const PLUGIN_ID = 'my-resources';
/** 只读工具读的那份文件经这个环境变量交给 MCP 子进程。 */
export const RESOURCES_FILE_ENV = 'FENG_MY_RESOURCES_FILE';
/** 起来后隔一会儿先查一次该不该提醒，别和开机时一堆插件抢。 */
export const FIRST_CHECK_DELAY_MS = 20 * 1000;
/** 之后每半小时再查一次：过了零点、电脑睡醒都能补上当天的提醒。 */
export const CHECK_EVERY_MS = 30 * 60 * 1000;

const GENERIC_ERROR = '我的资源没能完成这一步，再试一次；一直这样就重启风';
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

/** 定时器句柄收回：内核给的是 { dispose }，兜底的是清除函数。 */
function stopHandle(handle) {
  if (handle === null || handle === undefined) return;
  if (typeof handle === 'function') handle();
  else if (typeof handle.dispose === 'function') handle.dispose();
}

/** 内核的 resources.timer 优先（卸载时内核也会收）；单测或旧内核没有就用全局定时器。 */
function timersOf(resources) {
  const timer = isRecord(resources) && isRecord(resources['timer']) ? resources['timer'] : null;
  return {
    after(callback, ms) {
      if (timer !== null && typeof timer['setTimeout'] === 'function') {
        return timer['setTimeout'](callback, ms) ?? null;
      }
      const id = globalThis.setTimeout(callback, ms);
      return () => globalThis.clearTimeout(id);
    },
    every(callback, ms) {
      if (timer !== null && typeof timer['setInterval'] === 'function') {
        return timer['setInterval'](callback, ms) ?? null;
      }
      const id = globalThis.setInterval(callback, ms);
      return () => globalThis.clearInterval(id);
    },
  };
}

export default function apply(ctx, resources) {
  let disposed = false;
  const dataDir =
    isRecord(resources) && typeof resources['dataDir'] === 'string' && resources['dataDir'] !== ''
      ? resources['dataDir']
      : '';
  const pluginDir =
    isRecord(resources) && typeof resources['pluginDir'] === 'string' ? resources['pluginDir'] : '';
  const now =
    isRecord(resources) && typeof resources['now'] === 'function' ? resources['now'] : Date.now;
  const scopedFs = typeof ctx?.fs === 'function' ? ctx.fs() : null;
  const store =
    dataDir === '' || scopedFs === null
      ? null
      : createResourceStore({
          fs: scopedFs,
          root: dataDir,
          now,
          log: (level, message) => log(ctx, level, message),
        });
  const timers = timersOf(resources);
  const handles = new Set();

  async function listSorted() {
    const listed = await store.list();
    const today = todayKey(now());
    return { today, resources: sortResources(listed.resources, today), notice: listed.notice };
  }

  /** 该提醒的发出去并记下；同一天同一件只发一次，日子改了算新的一件。 */
  let checking = null;
  function checkReminders() {
    if (store === null || disposed) return Promise.resolve(0);
    if (checking !== null) return checking;
    checking = (async () => {
      const { resources: list } = await store.list();
      const sent = await store.reminders();
      const due = dueReminders(list, todayKey(now()), new Set(sent.keys()));
      if (due.length === 0 || disposed) return 0;
      for (const item of due) {
        ctx.emit(NOTIFY_EVENT, {
          type: NOTIFY_EVENT,
          pluginId: PLUGIN_ID,
          title: item.title,
          body: item.body,
          taskComplete: false,
        });
      }
      await store.markReminded(due.map((item) => item.key));
      return due.length;
    })()
      .catch((error) => {
        log(ctx, 'warn', `我的资源查到期提醒出错：${errorTextOf(error)}`);
        return 0;
      })
      .finally(() => {
        checking = null;
      });
    return checking;
  }

  async function execute(op, record) {
    if (store === null) return { ok: false, error: '我的资源的文件能力不可用，重启风再试' };
    switch (op) {
      case 'resources.list': {
        const listed = await listSorted();
        return { ok: true, remindDays: REMIND_DAYS, ...listed };
      }
      case 'resources.add':
        return store.add(record['fields']);
      case 'resources.update':
        return store.update(record);
      case 'resources.remove':
        return store.remove(record);
      default:
        return { ok: false, error: '这个版本的我的资源还不认得这个操作，更新风后再试' };
    }
  }

  const CHANGING_OPS = new Set(['resources.add', 'resources.update', 'resources.remove']);

  const onCommand = (payload) => {
    const record = isRecord(payload) ? payload : {};
    const op = typeof record['op'] === 'string' ? record['op'] : '';
    const requestId = typeof record['requestId'] === 'string' ? record['requestId'] : '';
    Promise.resolve()
      .then(() => execute(op, record))
      .then((result) => {
        if (disposed) return;
        emitState(ctx, { requestId, op, ...result });
        if (result.ok === true && CHANGING_OPS.has(op)) {
          emitState(ctx, { requestId: '', op: 'resources.changed', ok: true, changed: true });
          // 刚填的日子可能就在三天内：不等下一轮，马上查一次。
          void checkReminders();
        }
      })
      .catch((error) => {
        if (disposed) return;
        log(ctx, 'warn', `我的资源命令 ${op} 出错：${errorTextOf(error)}`);
        emitState(ctx, { requestId, op, ok: false, error: errorTextOf(error) });
      });
  };

  ctx.effect(() => {
    const stopCommand = ctx.on(COMMAND_EVENT, onCommand);
    return () => {
      if (typeof stopCommand === 'function') stopCommand();
    };
  }, 'my-resources:events');

  if (store !== null) {
    handles.add(timers.after(() => void checkReminders(), FIRST_CHECK_DELAY_MS));
    handles.add(timers.every(() => void checkReminders(), CHECK_EVERY_MS));
  }

  /**
   * 只读服务：派活插件取 mcpLaunch 给会话挂「查资源」；别的插件也能直接 list、query。
   * 关掉以后一律回空，不再给启动配置。
   */
  const service = Object.freeze({
    get mcpLaunch() {
      if (disposed || store === null || pluginDir === '') return null;
      return {
        command: process.execPath,
        args: [join(pluginDir, 'mcp', 'server.mjs')],
        env: { ELECTRON_RUN_AS_NODE: '1', [RESOURCES_FILE_ENV]: store.file },
      };
    },
    async list() {
      if (store === null || disposed) return [];
      return (await listSorted()).resources;
    },
    async query(filter) {
      if (store === null || disposed) return [];
      const listed = await listSorted();
      return queryResources(listed.resources, filter);
    },
    /** 单测和排查用：立刻查一次该不该提醒，回发了几条。 */
    checkReminders,
  });
  const stopProvide =
    isRecord(resources) && typeof resources['provide'] === 'function'
      ? resources['provide']('service', service)
      : null;

  return () => {
    disposed = true;
    for (const handle of handles) stopHandle(handle);
    handles.clear();
    if (isRecord(stopProvide) && typeof stopProvide.dispose === 'function') stopProvide.dispose();
    else if (typeof stopProvide === 'function') stopProvide();
  };
}
