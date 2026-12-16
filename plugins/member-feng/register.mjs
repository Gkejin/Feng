/** 把自建辅助蜂群「风」登记进成员注册表；只登记启动配置，不启动进程。 */

import { MEMBER_THINKING_NATIVE } from '@feng/contracts';
import { buildFengLaunch } from './launch.mjs';

export const FENG_MEMBER_ID = 'feng';
export const FENG_LABEL = '风';

/**
 * options 可传启动参数对象，也可传返回该对象的函数（运行期再决定用哪个模型）。
 * 可重复调用：热重载时用同一份定义覆盖，不会新增第二种成员。
 */
export function registerFengMember(registry, options = {}) {
  const resolve = typeof options === 'function' ? options : () => options;
  registry.register(FENG_MEMBER_ID, {
    label: FENG_LABEL,
    // 出方案稿时切到「只看不改」（agent/acp-agent.mjs 的 MODES）。
    draftMode: 'ask',
    // 思考档派活经启动环境交给风（plugins/dispatch/server/plan-start.mjs），风原样认八档。
    thinking: MEMBER_THINKING_NATIVE,
    launch: () => buildFengLaunch(resolve()),
  });
  return registry;
}
