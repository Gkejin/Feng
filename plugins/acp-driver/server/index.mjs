/** ACP 驱动插件：命令与结果都走事件，不向独立进程宿主暴露函数服务。 */
import { createAcpDriver, defaultAgentArgs, defaultSessionCwd } from '../driver.mjs';

/** 成员注册表经服务取，不直接 import 别的插件的文件；清单 requires 写了它，装载器先装注册表。 */
const MEMBER_REGISTRY_SERVICE = 'member-registry:registry';
const ACP_COMMAND_EVENT = 'acp/command';
const ACP_TRAFFIC_EVENT = 'acp/traffic';
const ACP_DRIVER_TRAFFIC_EVENT = 'acp-driver/traffic';
const PLUGIN_ID = 'acp-driver';

/** 基座日志：起会话失败、首条被丢弃各记一行，派活查得清卡在哪一步。 */
function logLine(ctx, level, message) {
  ctx.emit('plugin/log', { type: 'plugin/log', pluginId: PLUGIN_ID, level, message });
}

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
  // 只认两类明确信号：派活放回时发来的 mark-failed-start（专门原因 cannot_start），
  // 以及驱动自己播报的「ACP 命令失败」里写明是 start 那一步失败的那条（载荷 startFailed，老驱动不带时看 op）。
  // 暂停、全部暂停、用户叫停发的都是「成员已暂停 / 已停下」的 aborted，绝不记；
  // 中途切模型、取消这类非 start 命令失败也不记，否则正在跑的会话后面的话会被当成空转全吞掉
  // （e3f4136 拿裸 aborted 误记吞了话，t2116 又把非 start 的失败当成起会话失败）。
  const failedStarts = new Set();
  const stopFailedStart = ctx.on('member/attention', (payload) => {
    const record = isRecord(payload) ? payload : {};
    // 派活已用 mark-failed-start 明说，这里只兜住不是派活管的会话（比如群里直接发的 start）。
    if (record['reason'] !== 'aborted' || record['title'] !== 'ACP 命令失败') return;
    if (record['startFailed'] !== true && record['op'] !== 'start') return;
    if (record['memberId'] === 'antigravity') return;
    const sessionId = typeof record['sessionId'] === 'string' ? record['sessionId'] : '';
    if (sessionId !== '') failedStarts.add(sessionId);
  });

  // 基座和壳都从这个事件发命令，改名要两头一起改。
  driver.apply(ACP_COMMAND_EVENT, (payload) => {
    const record = isRecord(payload) ? payload : {};
    const op = record['op'];
    const sessionId = typeof record['sessionId'] === 'string' ? record['sessionId'] : '';
    if (op === 'mark-failed-start') {
      // 派活放回队里时带专门原因发来的：这条会话没起来，记下它挡住后续 prompt，不进 ACP 命令队列。
      if (sessionId !== '' && record['reason'] === 'cannot_start') {
        failedStarts.add(sessionId);
        logLine(ctx, 'warn', `会话 ${sessionId} 没起来，后面排队的首条不再发`);
      }
      return true;
    }
    if (op === 'close') {
      // 会话真关掉了：这条编号不再算「没起来」，下次带同一编号发话照常放过去（关的动作仍交回驱动）。
      if (sessionId !== '') failedStarts.delete(sessionId);
      return false;
    }
    if (op === 'start') {
      if (sessionId !== '') failedStarts.delete(sessionId);
    } else if (op === 'prompt' && failedStarts.has(sessionId)) {
      // 丢弃首条要留一行：不然只剩「派出去没起来」，看不出是首条被这里吞了。
      logLine(ctx, 'warn', `丢弃首条：会话 ${sessionId} 没起来，这条提示没发出去`);
      return true;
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
