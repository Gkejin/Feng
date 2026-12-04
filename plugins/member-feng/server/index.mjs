/**
 * 风成员插件后端：读写风的系统提示词、开关风能接的 MCP 服务器，命令进、事件出。
 * 正文就在风自己读的那几份文件里，这里不另存；改完从下一次新开的风会话起生效，续接的会话沿用开头那份。
 * 每段被替换前的正文存在插件数据目录，能对比、能回到上一版；清单配了默认的段能恢复默认。
 * MCP 服务器的开关写回风根目录的 MCP服务器.json，风下一次起来（下一次派活）就照新的接。
 */
import { join } from 'node:path';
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
export const COMMAND_EVENT = 'member-feng/command';
export const STATE_EVENT = 'member-feng/state';

/** 风的根目录：和风自己一样，设了 FENG_HOME 就用它，否则是仓库里的 apps/风/。 */
export function fengHome() {
  return process.env.FENG_HOME ?? fileURLToPath(new URL('../../../apps/风/', import.meta.url));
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

/**
 * 群会话彻底删掉后，风自己那份会话记录一起删；删没删掉都行——文件本来就不在当没事。
 * 文件读写一律经注入的 openFs，只放行 sessions 这一个目录（同 system-prompt.mjs）。
 */
async function removeFengSessionFile(openFs, home, sessionId) {
  if (
    typeof home !== 'string' ||
    home === '' ||
    typeof sessionId !== 'string' ||
    sessionId === ''
  ) {
    return false;
  }
  const dir = join(home, 'sessions');
  const file = fengSessionFile(home, sessionId);
  const fs = openFs([dir]);
  if (!(await fs.exists(file))) return false;
  await fs.remove(file, { force: true });
  return true;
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
   * 会话被彻底删掉（不是进「最近删除」）时，风自己那份记录一起删。
   * 别的插件各清各的，这里只管风的家目录；删不掉就留着，不挡删会话本身，也不回给界面报错。
   */
  async function forgetSession(payload) {
    const deleted = parseGroupsSessionDeletedEvent(payload);
    if (deleted === null) return;
    try {
      await removeFengSessionFile((allow) => ctx.fs({ allow }), home, deleted.sessionId);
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
  };
}
