/**
 * Claude 成员插件后端：只做一件事——群会话彻底删掉后，把 claude 为这个会话文件夹存的对话记录一起删。
 * 成员进程本身由 acp-driver 按 member-registry 的启动参数拉起，这里不起进程、不读登录。
 */
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  GROUPS_SESSION_DELETED_EVENT,
  PLUGIN_LOG_EVENT,
  parseGroupsSessionDeletedEvent,
} from '@feng/contracts';
import { removeClaudeSessionRecords } from '../history.mjs';

export const PLUGIN_ID = 'member-claude';
/** 本插件认的成员编号。 */
export const MEMBER_IDS = ['claude'];
/** 会话编号里有不安全字符时换成 h-<sha256 前 40 位>，和 acp-driver 建会话目录同一规则。 */
const SAFE_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;

/** 这个会话的独立工作目录：<数据文件夹>/会话/<编号>，和 acp-driver 的 t559 口径一致。 */
export function sessionDirOf(dataDir, sessionId) {
  const safe = SAFE_SESSION_ID.test(sessionId)
    ? sessionId
    : `h-${createHash('sha256').update(sessionId, 'utf8').digest('hex').slice(0, 40)}`;
  return join(dataDir, '会话', safe);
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

export default async function apply(ctx, resources) {
  // 再开时把关掉时撤下的成员放回派活名单；第一次装时名单里本来就有，放回什么也不做。
  const registry = memberRegistryOf(ctx);
  registry?.reinstate(MEMBER_IDS);
  const dataDir =
    isRecord(resources) && typeof resources.dataDir === 'string' ? resources.dataDir : '';
  // 家目录默认系统家目录；单测经 resources.homeDir 指到临时目录，不碰真家目录。
  const home =
    isRecord(resources) && typeof resources.homeDir === 'string' && resources.homeDir !== ''
      ? resources.homeDir
      : homedir();
  const log = (level, message) => {
    ctx.emit(PLUGIN_LOG_EVENT, { type: PLUGIN_LOG_EVENT, pluginId: PLUGIN_ID, level, message });
  };

  async function forgetSession(payload) {
    const deleted = parseGroupsSessionDeletedEvent(payload);
    if (deleted === null) return;
    // 这个会话里没 claude 说过话，就没有它的记录。
    if (deleted.memberIds.length > 0 && !deleted.memberIds.some((id) => MEMBER_IDS.includes(id))) {
      return;
    }
    if (dataDir === '') return;
    try {
      await removeClaudeSessionRecords({
        home,
        sessionDir: sessionDirOf(dataDir, deleted.sessionId),
        log,
      });
    } catch (error) {
      log(
        'warn',
        `Claude 记录清理没做成：${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  const stop =
    typeof ctx.on === 'function'
      ? ctx.on(GROUPS_SESSION_DELETED_EVENT, (payload) => {
          void forgetSession(payload);
        })
      : null;
  // 插件关掉时退订：不退订的话关掉的插件还会去删文件；成员也撤出派活名单，免得还往关掉的成员派活。
  return () => {
    stop?.();
    (registry ?? memberRegistryOf(ctx))?.withdraw(MEMBER_IDS);
  };
}
