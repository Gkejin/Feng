/** ACP 驱动插件：命令与结果都走事件，不向独立进程宿主暴露函数服务。 */
import { QUESTION_SKIP_SECONDS_SETTING_KEY } from '@feng/contracts';
import { createAcpDriver, defaultAgentArgs, defaultSessionCwd } from '../driver.mjs';

/** 成员注册表经服务取，不直接 import 别的插件的文件；清单 requires 写了它，装载器先装注册表。 */
const MEMBER_REGISTRY_SERVICE = 'member-registry:registry';
/** 设置服务：清单 optional 里写了它，没装（安全模式、单测）就按默认。 */
const SETTINGS_SERVICE = 'settings:service';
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
    // 问答卡静默跳过秒数每张卡现读：设置改了下一张卡就按新的算；设置服务没装就一直等。
    questionSkipSeconds: () => {
      try {
        const values = ctx[SETTINGS_SERVICE]?.all?.()?.values;
        return isRecord(values) ? values[QUESTION_SKIP_SECONDS_SETTING_KEY] : 0;
      } catch {
        return 0;
      }
    },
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

  // 起会话没起来由 driver 自己记账（failedStarts）：重派同一会话号必须重新起进程。
  // 派活放回队里时的 mark-failed-start 必须传到 driver 那一层，不能在这里拦截；
  // 本层只挡住「排队首条」的空转，驱动自己播报的 start 失败仍照旧兜住。
  const queuedFailedStarts = new Set();
  const stopFailedStart = ctx.on('member/attention', (payload) => {
    const record = isRecord(payload) ? payload : {};
    if (record['reason'] !== 'aborted' || record['title'] !== 'ACP 命令失败') return;
    if (record['startFailed'] !== true && record['op'] !== 'start') return;
    if (record['memberId'] === 'antigravity') return;
    const sessionId = typeof record['sessionId'] === 'string' ? record['sessionId'] : '';
    if (sessionId !== '') queuedFailedStarts.add(sessionId);
  });
  driver.apply(ACP_COMMAND_EVENT, (payload) => {
    const record = isRecord(payload) ? payload : {};
    const op = record['op'];
    const sessionId = typeof record['sessionId'] === 'string' ? record['sessionId'] : '';
    if (op === 'mark-failed-start') {
      // 派活放回队里时带专门原因发来的：这条会话没起来，记下它挡住后续 prompt，不进 ACP 命令队列。
      if (sessionId !== '' && record['reason'] === 'cannot_start') {
        queuedFailedStarts.add(sessionId);
        logLine(ctx, 'warn', `会话 ${sessionId} 没起来，后面排队的首条不再发`);
      }
      return false;
    }
    if (op === 'close' || op === 'kill-parent' || op === 'start') {
      // 会话关掉、杀掉或重派时，清掉本层的排队标记；驱动那一层也按其命令清理。
      if (sessionId !== '') queuedFailedStarts.delete(sessionId);
    } else if (op === 'prompt' && queuedFailedStarts.has(sessionId)) {
      // 丢弃首条要留一行：不然只剩「派出去没起来」，看不出是首条被这里吞了。
      logLine(ctx, 'warn', `丢弃首条：会话 ${sessionId} 没起来，这条提示没发出去`);
      return true;
    }
    return handleTrafficCommand(record);
  });
  return async () => {
    // 宿主给的 ctx.on 返回值有的是函数、有的是带 dispose 的句柄，两种都要释放。
    if (typeof stopFailedStart === 'function') {
      stopFailedStart();
    } else {
      stopFailedStart?.dispose?.();
    }
    queuedFailedStarts.clear();
    await driver.dispose();
  };
}
