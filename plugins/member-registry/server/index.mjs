/** 成员注册表插件：把共享注册表登记为服务，供驱动从注册表取启动参数。 */
import { configureClaudeFromWhere, sharedRegistry } from '../registry.mjs';

const MEMBER_REGISTRY_COMMAND_EVENT = 'member-registry/command';
const MEMBER_REGISTRY_STATE_EVENT = 'member-registry/state';

/** 经受控接口跑一次 `where claude`；找不到、超时或出错都给空，不让装载失败。 */
async function whereClaude(exec) {
  if (exec === null || typeof exec !== 'object' || typeof exec.run !== 'function') {
    return '';
  }
  try {
    const result = await exec.run('where', ['claude'], { timeoutMs: 3000 });
    return result.code === 0 ? result.stdout : '';
  } catch {
    return '';
  }
}

/** 报出去的名单：只给测试用的假成员只在端到端换假成员时才报，正式用的人建群时看不到。 */
export function visibleMembers(registry = sharedRegistry, env = process.env) {
  const showTestOnly = env['FENG_E2E_FAKE_MEMBERS'] === '1';
  return registry
    .list()
    .filter((member) => showTestOnly || registry.get(member.id)?.testOnly !== true);
}

export default async function apply(ctx, resources) {
  configureClaudeFromWhere(await whereClaude(resources?.exec));
  const stopProvide = resources.provide('registry', sharedRegistry);
  /** 名单只报编号和显示名：别的插件（群服务建群时）经消息拿，不碰启动参数。 */
  const emitState = () => {
    ctx.emit(MEMBER_REGISTRY_STATE_EVENT, {
      type: MEMBER_REGISTRY_STATE_EVENT,
      pluginId: 'member-registry',
      members: visibleMembers(),
    });
  };
  const stopCommand = ctx.on(MEMBER_REGISTRY_COMMAND_EVENT, (payload) => {
    const record = payload !== null && typeof payload === 'object' ? payload : {};
    if (record['op'] === 'list') {
      emitState();
      return;
    }
    if (record['op'] !== 'register' || typeof record['memberId'] !== 'string') {
      return;
    }
    const definition = record['definition'];
    if (definition === null || typeof definition !== 'object') {
      return;
    }
    sharedRegistry.register(record['memberId'], definition);
  });
  // 名单一变就报：经消息登记的（Marvis）、别的插件直接调服务登记的（派活登记风）都算。
  const stopWatch = sharedRegistry.onChange(emitState);
  // 装好就报一次：比它先装好的插件发的 list 没人接，靠这一次拿到名单。
  emitState();
  return () => {
    stopWatch();
    stopCommand?.();
    stopProvide.dispose();
  };
}
