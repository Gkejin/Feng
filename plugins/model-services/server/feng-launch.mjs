/**
 * 风模型启动同步的纯逻辑：按设置算出风成员、管家两位要用的模型，不碰密钥明文、不发请求。
 * 外壳在基座重连或模型设置变了时发一条 fengLaunch 命令；这里算好配置和对应服务编号，
 * 明文那步仍留在外壳：外壳按服务编号解出密钥，再推给基座内存。
 */
import {
  FENG_MODEL_LAUNCH_ROLES,
  FENG_MODEL_LAUNCH_SETTING_KEYS,
  MODEL_SERVICES_SETTING_KEY,
  fengModelLaunchOf,
  parseModelServices,
  resolveModelChoice,
} from '@feng/contracts';

export const FENG_LAUNCH_OP = 'fengLaunch';

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 算出一位的启动配置；apiKey 恒为空，外壳按 serviceId 补明文后才推。 */
export function resolveFengLaunch(values, role = 'feng') {
  const source = isRecord(values) ? values : {};
  const { services } = parseModelServices(source[MODEL_SERVICES_SETTING_KEY]);
  const chosen = resolveModelChoice(services, source[FENG_MODEL_LAUNCH_SETTING_KEYS[role]]);
  if (chosen === null) return null;
  const launch = fengModelLaunchOf(chosen.service, chosen.model, '');
  return {
    role,
    serviceId: chosen.service.id,
    api: launch.api,
    baseUrl: launch.baseUrl,
    model: launch.model,
    apiKey: '',
  };
}

/** 按基座认的顺序列出两位：null 表示清掉，风走默认。 */
export function buildFengLaunchPayload(values) {
  return {
    op: FENG_LAUNCH_OP,
    roles: FENG_MODEL_LAUNCH_ROLES.map((role) => resolveFengLaunch(values, role)),
  };
}
