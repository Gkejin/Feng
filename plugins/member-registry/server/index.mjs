/** 成员注册表插件：把共享注册表登记为服务，供驱动从注册表取启动参数。 */
import { configureClaudeFromWhere, sharedRegistry } from '../registry.mjs';

const MEMBER_REGISTRY_COMMAND_EVENT = 'member-registry/command';
const MEMBER_REGISTRY_STATE_EVENT = 'member-registry/state';
const MEMBER_REGISTRY_COMMAND_RESULT_EVENT = 'member-registry/command-result';

/** 内置成员由默认登记表或各自插件经服务登记，外部消息不许借 register 盖掉它们的启动命令。 */
const BUILTIN_MEMBER_IDS = new Set([
  'claude',
  'codex',
  'antigravity',
  'antigravity-claude',
  'fake',
  'fake-member',
  'feng',
  'marvis',
]);

/** 校验经消息登记的自定义成员：编号、command、args 类型不对或想盖内置成员，都退回并写清原因。 */
export function validateRegistration(memberId, definition) {
  if (typeof memberId !== 'string' || memberId.trim() === '') {
    return { ok: false, reason: '成员编号必须是非空字符串' };
  }
  if (BUILTIN_MEMBER_IDS.has(memberId)) {
    return { ok: false, reason: `成员 ${memberId} 是内置成员，不能被覆盖` };
  }
  if (definition === null || typeof definition !== 'object' || Array.isArray(definition)) {
    return { ok: false, reason: '成员定义必须是对象' };
  }
  if (definition['command'] !== undefined && typeof definition['command'] !== 'string') {
    return { ok: false, reason: '启动命令 command 必须是字符串' };
  }
  if (
    definition['args'] !== undefined &&
    (!Array.isArray(definition['args']) ||
      definition['args'].some((arg) => typeof arg !== 'string'))
  ) {
    return { ok: false, reason: '启动参数 args 必须是字符串数组' };
  }
  return { ok: true, reason: '' };
}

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
    if (record['op'] !== 'register') {
      return;
    }
    const memberId = record['memberId'];
    const definition = record['definition'];
    const verdict = validateRegistration(memberId, definition);
    if (!verdict.ok) {
      const reason = `[member-registry] 登记 ${String(memberId)} 被拒：${verdict.reason}`;
      process.stderr.write(reason + '\n');
      ctx.emit(MEMBER_REGISTRY_COMMAND_RESULT_EVENT, {
        type: MEMBER_REGISTRY_COMMAND_RESULT_EVENT,
        pluginId: 'member-registry',
        op: 'register',
        memberId: typeof memberId === 'string' ? memberId : '',
        ok: false,
        reason: verdict.reason,
      });
      return;
    }
    sharedRegistry.register(memberId, definition);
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
