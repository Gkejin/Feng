/** ACP 驱动插件：命令与结果都走事件，不向独立进程宿主暴露函数服务。 */
import { createAcpDriver, defaultAgentArgs, defaultSessionCwd } from '../driver.mjs';

/** 成员注册表经服务取，不直接 import 别的插件的文件；清单 requires 写了它，装载器先装注册表。 */
const MEMBER_REGISTRY_SERVICE = 'member-registry:registry';
const ACP_COMMAND_EVENT = 'acp/command';
const ACP_TRAFFIC_EVENT = 'acp/traffic';
const ACP_DRIVER_TRAFFIC_EVENT = 'acp-driver/traffic';
const PLUGIN_ID = 'acp-driver';

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteLimit(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return undefined;
}

export default async function apply(ctx, resources, options = {}) {
  // e2e 给所有真成员换假命令行；注册表里 claude、feng 这些真成员的启动配置只给真机用。
  const e2eFakeMembers = process.env['FENG_E2E_FAKE_MEMBERS'] === '1';
  const fakeReported = new Set();
  // 每次用时再取服务：注册表插件热重载后拿到的是新登记的那份；取不到就按没登记处理。
  const registry = () => ctx[MEMBER_REGISTRY_SERVICE] ?? null;
  const driver = createAcpDriver(ctx, resources, {
    // 成员进程的默认工作目录用数据文件夹：站在「程序」里会挡启动器换版改名。
    cwd: defaultSessionCwd(resources?.['dataDir']),
    // 没显式给工作目录的会话落在「数据/会话/<会话编号>」里，删会话时整目录删。
    dataDir: resources?.['dataDir'],
    resolveLaunch: (memberId, overrides) => {
      // 登记里标了 testOnly 的假成员只在端到端和单测里起：正式用起会话直接回失败，
      // 不把假成员脚本的回复当成这个成员说的话。
      if (
        !e2eFakeMembers &&
        process.env['VITEST'] !== 'true' &&
        registry()?.get(memberId)?.testOnly === true
      ) {
        throw new Error(`测试用的假成员只在测试里能起，这次没有起会话：成员 ${memberId}`);
      }
      if (e2eFakeMembers && memberId !== 'fake-member') {
        if (!fakeReported.has(memberId)) {
          process.stderr.write(`[e2e] 成员 ${memberId} 的真驱动拒绝启动，已换假驱动\n`);
          fakeReported.add(memberId);
        }
        return { command: process.execPath, args: defaultAgentArgs() };
      }
      return registry()?.resolveLaunchWithOverrides(memberId, overrides) ?? null;
    },
    resolveMember: (memberId) => registry()?.get(memberId),
    onTrafficFrame: (frame) => {
      ctx.emit(ACP_TRAFFIC_EVENT, {
        type: ACP_TRAFFIC_EVENT,
        pluginId: PLUGIN_ID,
        memberId: frame.memberId,
        sessionId: frame.sessionId,
        frame,
      });
    },
    ...options,
    e2eFakeMembers,
  });

  function emitTrafficResult(sessionId, frames) {
    ctx.emit(ACP_DRIVER_TRAFFIC_EVENT, {
      type: ACP_DRIVER_TRAFFIC_EVENT,
      pluginId: PLUGIN_ID,
      sessionId,
      frames,
    });
  }

  function handleTrafficCommand(record) {
    const op = typeof record['op'] === 'string' ? record['op'] : '';
    if (op !== 'listTraffic' && op !== 'clearTraffic') {
      return false;
    }
    const sessionId = typeof record['sessionId'] === 'string' ? record['sessionId'] : '';
    if (op === 'clearTraffic') {
      driver.clearTraffic(sessionId === '' ? undefined : sessionId);
      emitTrafficResult(sessionId, []);
      return true;
    }
    const options = {};
    const limit = finiteLimit(record['limit']);
    if (limit !== undefined) {
      options.limit = limit;
    }
    if (typeof record['kind'] === 'string' && record['kind'] !== '') {
      options.kind = record['kind'];
    }
    emitTrafficResult(sessionId, driver.listTraffic(sessionId, options));
    return true;
  }

  // 起会话当场失败的那条会话：派活已把任务放回队里，后面排队的 prompt 不许再拉起一条进程空转。
  const failedStarts = new Set();
  const stopFailedStart = ctx.on('member/attention', (payload) => {
    const record = isRecord(payload) ? payload : {};
    if (record['reason'] !== 'aborted') return;
    const sessionId = typeof record['sessionId'] === 'string' ? record['sessionId'] : '';
    if (sessionId !== '') failedStarts.add(sessionId);
  });

  // 基座和壳都从这个事件发命令，改名要两头一起改。
  driver.apply(ACP_COMMAND_EVENT, (payload) => {
    const record = isRecord(payload) ? payload : {};
    if (record['op'] === 'start') {
      const sessionId = typeof record['sessionId'] === 'string' ? record['sessionId'] : '';
      failedStarts.delete(sessionId);
    } else if (record['op'] === 'prompt') {
      const sessionId = typeof record['sessionId'] === 'string' ? record['sessionId'] : '';
      if (failedStarts.has(sessionId)) return true;
    }
    return handleTrafficCommand(record);
  });
  return async () => {
    // 不同宿主给的 ctx.on 返回值不一样：有的是函数，有的是带 dispose 的句柄，两种都要释放。
    if (typeof stopFailedStart === 'function') {
      stopFailedStart();
    } else {
      stopFailedStart?.dispose?.();
    }
    failedStarts.clear();
    await driver.dispose();
  };
}
