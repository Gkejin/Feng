/**
 * 风成员插件后端：读写风的系统提示词、开关风能接的 MCP 服务器，命令进、事件出。
 * 正文就在风自己读的那几份文件里，这里不另存；改完从下一次新开的风会话起生效，续接的会话沿用开头那份。
 * 每段被替换前的正文存在插件数据目录，能对比、能回到上一版；清单配了默认的段能恢复默认。
 * MCP 服务器的开关写回风根目录的 MCP服务器.json，风下一次起来（下一次派活）就照新的接。
 */
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  GROUPS_SESSION_DELETED_EVENT,
  MEMORY_COMPOSE_SERVICE,
  MEMORY_SKILLS_DIR_NAME,
  parseGroupsSessionDeletedEvent,
} from '@feng/contracts';
import { fengSessionIdOf } from '../agent/acp-agent.mjs';
import { readMcpServers, setMcpServerEnabled } from '../mcp.mjs';
import { readState, resetSection, restorePrevious, writeSection } from '../system-prompt.mjs';

export const PLUGIN_ID = 'member-feng';
/** 本插件认的成员编号：风的启动配置由派活登记，这里只管关掉时撤下、再开时放回。 */
export const MEMBER_IDS = ['feng'];
export const COMMAND_EVENT = 'member-feng/command';
export const STATE_EVENT = 'member-feng/state';

/** 风的根目录：和风自己一样，设了 FENG_HOME 就用它，否则是仓库里的 apps/风/。 */
export function fengHome() {
  return process.env.FENG_HOME ?? fileURLToPath(new URL('../../../apps/风/', import.meta.url));
}

/** 成员注册表服务名：清单里记成可选依赖，注册表没装时本插件照常起，只是不撤不放。 */
const MEMBER_REGISTRY_SERVICE = 'member-registry:registry';

/** 取成员注册表：没装、没起来或不认 withdraw/reinstate 的老注册表都给 null。 */
function memberRegistryOf(ctx) {
  try {
    const reflect = ctx?.reflect;
    const registry =
      typeof reflect?.get === 'function'
        ? reflect.get(MEMBER_REGISTRY_SERVICE, false)
        : ctx?.[MEMBER_REGISTRY_SERVICE];
    return registry !== null &&
      typeof registry === 'object' &&
      typeof registry.withdraw === 'function' &&
      typeof registry.reinstate === 'function'
      ? registry
      : null;
  } catch {
    return null;
  }
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 风把这个会话的记录存在哪：风的家目录下 sessions/<编号>.jsonl，
 * 和 apps/风/src/config.ts 的 getSessionsDir 同一口径；编号怎么算见 agent/acp-agent.mjs 的 fengSessionIdOf
 * （风成员接会话时拿同一个编号当 --session-id）。
 */
function fengSessionFile(home, sessionId) {
  return join(home, 'sessions', `${fengSessionIdOf(sessionId)}.jsonl`);
}

function textOf(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** 一条要删的会话：给会话号就照 fengSessionFile 算文件，给绝对路径就原样用；显式 id 只作回执名。 */
function sessionItemOf(item) {
  if (typeof item === 'string') {
    const value = item.trim();
    return isAbsolute(value)
      ? { id: value, sessionId: '', path: value }
      : { id: value, sessionId: value, path: '' };
  }
  if (!isRecord(item)) return { id: '', sessionId: '', path: '' };
  const explicit = textOf(item['id']);
  const givenPath = textOf(item['path']) || textOf(item['sessionPath']) || textOf(item['filePath']);
  const path = givenPath !== '' ? givenPath : isAbsolute(explicit) ? explicit : '';
  const sessionId =
    textOf(item['sessionId']) || textOf(item['groupSessionId']) || (path === '' ? explicit : '');
  return { id: explicit || path || sessionId, sessionId, path };
}

/** 只认 sessions/ 里的文件，且不能是这个目录本身；前后缀相近的兄弟目录不放行。 */
function inSessionsDir(home, file) {
  if (!isAbsolute(file)) return false;
  const rel = relative(resolve(home, 'sessions'), resolve(file));
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/**
 * 把风的会话记录逐条送进回收站，用户能自己还原；文件本来就不在算成功并标 missing。
 * 文件读写一律经注入的 openFs，只放行 sessions 这一个目录（同 system-prompt.mjs）；
 * 不在这个目录里的路径一律拒绝，不碰。每条回 { id, ok, error }，一条失败不挡别的。
 */
async function deleteFengSessions(openFs, home, items) {
  const list = Array.isArray(items) ? items : [items];
  const results = [];
  const validHome = typeof home === 'string' && home !== '';
  const dir = validHome ? join(home, 'sessions') : '';
  let fs;
  for (const item of list) {
    const resolved = sessionItemOf(item);
    if (!validHome) {
      results.push({ id: resolved.id, ok: false, error: '风的根目录未设置' });
      continue;
    }
    let file;
    if (resolved.path !== '') {
      if (!inSessionsDir(home, resolved.path)) {
        results.push({
          id: resolved.id,
          ok: false,
          error: `不在风的会话目录 sessions/ 下：${resolved.path}`,
        });
        continue;
      }
      file = resolve(resolved.path);
    } else if (resolved.sessionId !== '') {
      file = fengSessionFile(home, resolved.sessionId);
    } else {
      results.push({ id: resolved.id, ok: false, error: '缺少会话号或会话文件路径' });
      continue;
    }
    try {
      fs ??= openFs([dir]);
      if (!(await fs.exists(file))) {
        results.push({ id: resolved.id, ok: true, error: '', missing: true });
        continue;
      }
      await fs.trash(file);
      results.push({ id: resolved.id, ok: true, error: '' });
    } catch (error) {
      results.push({ id: resolved.id, ok: false, error: messageOf(error) });
    }
  }
  return results;
}

/**
 * 读写服务：openFs(允许的目录) 返回受限的文件读写口，dataDir 存各段上一版。
 * extraSkillDirs() 给派活会一起交给风的技能文件夹（「我的」里的「技能」），预览和风实际读到的一样。
 * 写动作排队一个个做，连点两下也不会交错着读写上一版或那份 MCP 配置。
 */
export function createMemberFengService({ home, dataDir, openFs, extraSkillDirs = () => [] }) {
  let queue = Promise.resolve();
  const serial = (task) => {
    const run = queue.then(task, task);
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
  return {
    getSystemPrompt() {
      return readState(openFs, home, dataDir, extraSkillDirs());
    },
    // 改完再按同一口径读一遍：整份预览里也带着「我的」里的技能。
    setSystemPromptSection(name, text, baseDigest) {
      return serial(async () => {
        await writeSection(openFs, home, dataDir, name, text, baseDigest);
        return readState(openFs, home, dataDir, extraSkillDirs());
      });
    },
    resetSystemPromptSection(name, baseDigest) {
      return serial(async () => {
        await resetSection(openFs, home, dataDir, name, baseDigest);
        return readState(openFs, home, dataDir, extraSkillDirs());
      });
    },
    restorePreviousSystemPromptSection(name, baseDigest) {
      return serial(async () => {
        await restorePrevious(openFs, home, dataDir, name, baseDigest);
        return readState(openFs, home, dataDir, extraSkillDirs());
      });
    },
    getMcpServers() {
      return readMcpServers(openFs, home);
    },
    setMcpServerEnabled(name, enabled) {
      return serial(() => setMcpServerEnabled(openFs, home, name, enabled));
    },
    deleteSessions(items) {
      return deleteFengSessions(openFs, home, items);
    },
  };
}

/** 记忆插件给的记忆文件夹（「我的」）在哪；记忆插件没装、没起来或没接上就是空串。 */
function memoryHome(ctx) {
  try {
    const reflect = ctx['reflect'];
    const service =
      isRecord(reflect) && typeof reflect['get'] === 'function'
        ? reflect['get'](MEMORY_COMPOSE_SERVICE)
        : ctx[MEMORY_COMPOSE_SERVICE];
    const home =
      isRecord(service) && typeof service['homeDir'] === 'function' ? service['homeDir']() : '';
    return typeof home === 'string' ? home : '';
  } catch {
    return '';
  }
}

export default async function apply(ctx, resources) {
  // 再开时把关掉时撤下的风放回派活名单；第一次装时名单里本来就有，放回什么也不做。
  const registry = memberRegistryOf(ctx);
  registry?.reinstate(MEMBER_IDS);
  const home = fengHome();
  const service = createMemberFengService({
    home,
    dataDir: isRecord(resources) ? resources.dataDir : undefined,
    openFs: (allow) => ctx.fs({ allow }),
    extraSkillDirs: () => {
      const home = memoryHome(ctx);
      return home === '' ? [] : [join(home, MEMORY_SKILLS_DIR_NAME)];
    },
  });

  const stopProvide =
    isRecord(resources) && typeof resources.provide === 'function'
      ? resources.provide('service', service)
      : null;

  function emitState(state) {
    ctx.emit(STATE_EVENT, { type: STATE_EVENT, pluginId: PLUGIN_ID, state });
  }

  /** 系统提示词的四个动作：结果是各段和整份预览。 */
  const promptHandlers = {
    get: () => service.getSystemPrompt(),
    set: (record) =>
      service.setSystemPromptSection(record['section'], record['text'], record['baseDigest']),
    reset: (record) => service.resetSystemPromptSection(record['section'], record['baseDigest']),
    restore: (record) =>
      service.restorePreviousSystemPromptSection(record['section'], record['baseDigest']),
  };

  /** MCP 服务器的两个动作：结果是每台开没开。 */
  const mcpHandlers = {
    mcpGet: () => service.getMcpServers(),
    mcpSet: (record) => service.setMcpServerEnabled(record['server'], record['enabled']),
  };

  async function handleCommand(payload) {
    const record = isRecord(payload) ? payload : {};
    const op = record['op'];
    if (typeof op !== 'string') return;
    if (Object.hasOwn(promptHandlers, op)) {
      try {
        const { sections, preview } = await promptHandlers[op](record);
        emitState({ op, sections, preview });
      } catch (error) {
        emitState({ op, error: messageOf(error) });
      }
      return;
    }
    if (Object.hasOwn(mcpHandlers, op)) {
      try {
        emitState({ op, mcp: await mcpHandlers[op](record) });
      } catch (error) {
        emitState({ op, error: messageOf(error) });
      }
    }
  }

  const stopCommand =
    typeof ctx.on === 'function'
      ? ctx.on(COMMAND_EVENT, (payload) => {
          void handleCommand(payload);
        })
      : null;

  /**
   * 会话被彻底删掉（不是进「最近删除」）时，风自己那份记录一起送进回收站。
   * 别的插件各清各的，这里只管风的家目录；删不掉就留着，不挡删会话本身，也不回给界面报错。
   */
  async function forgetSession(payload) {
    const deleted = parseGroupsSessionDeletedEvent(payload);
    if (deleted === null) return;
    try {
      await deleteFengSessions((allow) => ctx.fs({ allow }), home, [
        { sessionId: deleted.sessionId },
      ]);
    } catch {
      // 文件被占用、目录不在：记不下来就算了，会话已经删掉。
    }
  }

  const stopSessionDeleted =
    typeof ctx.on === 'function'
      ? ctx.on(GROUPS_SESSION_DELETED_EVENT, (payload) => forgetSession(payload))
      : null;

  return () => {
    stopSessionDeleted?.();
    stopCommand?.();
    stopProvide?.dispose?.();
    // 插件关掉时把风撤出派活名单，免得还往关掉的成员派活。
    (registry ?? memberRegistryOf(ctx))?.withdraw(MEMBER_IDS);
  };
}
