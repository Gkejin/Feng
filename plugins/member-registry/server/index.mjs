/** 成员注册表插件：把共享注册表登记为服务，供驱动从注册表取启动参数。 */
// 内置成员名单在 registry.mjs 一处定义：外部消息不许借 register 盖掉、也不许借 unregister 撤掉它们。
import { membersOfDisabledPlugins } from '@feng/contracts';
import { configureClaudeFromWhere, isBuiltinMemberId, sharedRegistry } from '../registry.mjs';

const MEMBER_REGISTRY_COMMAND_EVENT = 'member-registry/command';
const MEMBER_REGISTRY_STATE_EVENT = 'member-registry/state';
const MEMBER_REGISTRY_COMMAND_RESULT_EVENT = 'member-registry/command-result';

/** 校验经消息登记的自定义成员：编号、command、args 类型不对或想盖内置成员，都退回并写清原因。 */
export function validateRegistration(memberId, definition) {
  if (typeof memberId !== 'string' || memberId.trim() === '') {
    return { ok: false, reason: '成员编号必须是非空字符串' };
  }
  if (isBuiltinMemberId(memberId)) {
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

/** 校验经消息撤销的成员：编号得是非空字符串，内置成员一律不许外部撤。 */
export function validateUnregistration(memberId) {
  if (typeof memberId !== 'string' || memberId.trim() === '') {
    return { ok: false, reason: '成员编号必须是非空字符串' };
  }
  if (isBuiltinMemberId(memberId)) {
    return { ok: false, reason: `成员 ${memberId} 是内置成员，不能被外部撤销` };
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

/**
 * settings:service 在清单的 optional 里，基座不 inject：直接读属性会抛，以前一抛就当「没关任何插件」。
 * 先直接取，抛了或没有再借 reflect 现取；都取不到给 null。
 */
function settingsServiceOf(ctx) {
  try {
    const direct = ctx?.['settings:service'];
    if (direct !== undefined && direct !== null) return direct;
  } catch {
    // 没 inject 时直接取会抛，继续走 reflect。
  }
  try {
    return typeof ctx?.reflect?.get === 'function'
      ? (ctx.reflect.get('settings:service', false) ?? null)
      : null;
  } catch {
    return null;
  }
}

/** 设置里关掉的插件编号；读不到按没关算（成员插件开着时它自己会放回，不会多撤）。 */
function disabledPluginIdsOf(ctx) {
  try {
    const settings = settingsServiceOf(ctx);
    const value =
      typeof settings?.get === 'function' ? settings.get('plugins.disabled') : undefined;
    return Array.isArray(value) ? value.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

export default async function apply(ctx, resources) {
  configureClaudeFromWhere(await whereClaude(resources?.exec));
  // 关掉的成员插件重启后不装载、没人撤：默认名单和派活登记的那几位按设置在这里先撤出，
  // 插件再开时它自己 apply 会放回（reinstate）。
  sharedRegistry.withdraw(membersOfDisabledPlugins(disabledPluginIdsOf(ctx)));
  const stopProvide = resources.provide('registry', sharedRegistry);
  /** 名单只报编号和显示名：别的插件（群服务建群时）经消息拿，不碰启动参数。 */
  const emitState = () => {
    ctx.emit(MEMBER_REGISTRY_STATE_EVENT, {
      type: MEMBER_REGISTRY_STATE_EVENT,
      pluginId: 'member-registry',
      members: visibleMembers(),
    });
  };
  const emitResult = (op, memberId, ok, reason) => {
    ctx.emit(MEMBER_REGISTRY_COMMAND_RESULT_EVENT, {
      type: MEMBER_REGISTRY_COMMAND_RESULT_EVENT,
      pluginId: 'member-registry',
      op,
      memberId: typeof memberId === 'string' ? memberId : '',
      ok,
      reason,
    });
  };
  /** 经消息撤自定义成员：内置成员不许外部撤，名单里没有的也写清原因。 */
  const handleUnregister = (memberId) => {
    const verdict = validateUnregistration(memberId);
    if (!verdict.ok) {
      process.stderr.write(`[member-registry] 撤销 ${String(memberId)} 被拒：${verdict.reason}\n`);
      emitResult('unregister', memberId, false, verdict.reason);
      return;
    }
    if (!sharedRegistry.unregister(memberId)) {
      emitResult('unregister', memberId, false, `名单里没有成员 ${memberId}`);
      return;
    }
    emitResult('unregister', memberId, true, '');
  };
  const stopCommand = ctx.on(MEMBER_REGISTRY_COMMAND_EVENT, (payload) => {
    const record = payload !== null && typeof payload === 'object' ? payload : {};
    if (record['op'] === 'list') {
      emitState();
      return;
    }
    if (record['op'] === 'unregister') {
      handleUnregister(record['memberId']);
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
      emitResult('register', memberId, false, verdict.reason);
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
